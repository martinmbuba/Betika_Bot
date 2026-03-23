const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

// Import prediction modules
const StatisticalPredictor = require('./prediction/statisticalPredictor');
const MLPredictor = require('./prediction/mlPredictor');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Store data history
let multiplierHistory = [];
const MAX_HISTORY = 100;

// Track current game state
let currentGameState = {
    receivingLiveData: false,
    isFlying: false,
    liveMultiplier: null,
    lastCrash: null,
    roundId: null,
    lastUpdate: null
};

// Initialize predictors
const statisticalPredictor = new StatisticalPredictor();
const mlPredictor = new MLPredictor();

// Combined prediction weight (ML gets more weight as it learns)
let mlWeight = 0.3;
let statisticalWeight = 0.7;

// Track current round state to align live updates and final results
let currentRound = {
    id: null,
    isFlying: false,
    liveValue: null
};

// Serve static files from public directory
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

// API endpoints
app.get('/api/prediction', async (req, res) => {
    const prediction = await getCombinedPrediction();
    res.json(prediction);
});

app.get('/api/history', (req, res) => {
    res.json({ history: multiplierHistory });
});

// Get current game state (live multiplier, last crash, etc.)
app.get('/api/game-state', (req, res) => {
    res.json({
        isFlying: currentGameState.isFlying,
        liveMultiplier: currentGameState.liveMultiplier,
        lastCrash: currentGameState.lastCrash,
        roundId: currentGameState.roundId,
        lastUpdate: currentGameState.lastUpdate,
        historyCount: multiplierHistory.length
    });
});

app.get('/api/stats', (req, res) => {
    const stats = {
        totalRounds: multiplierHistory.length,
        averageMultiplier: multiplierHistory.length > 0 
            ? multiplierHistory.reduce((a, b) => a + b, 0) / multiplierHistory.length 
            : 0,
        mlWeight,
        statisticalWeight,
        lastCrash: currentGameState.lastCrash,
        isFlying: currentGameState.isFlying
    };
    res.json(stats);
});

// Manual update endpoint for scraper fallback
app.post('/api/manual-update', async (req, res) => {
    const { value, timestamp, isLive } = req.body;
    
    // Handle live multiplier updates from bot
    if (isLive) {
        currentGameState.isFlying = true;
        currentGameState.receivingLiveData = true;
        currentGameState.liveMultiplier = parseFloat(value);
        currentGameState.lastUpdate = new Date().toISOString();
        
        // Stop simulation when receiving live data
        stopSimulation();
        
        // Broadcast live multiplier to all clients
        io.emit('liveMultiplier', {
            value: parseFloat(value),
            roundId: currentGameState.roundId || Date.now(),
            timestamp: currentGameState.lastUpdate,
            isFlying: true
        });
        
        return res.json({ success: true, isLive: true });
    }

    if (!value || isNaN(parseFloat(value))) {
        return res.status(400).json({ error: 'Invalid value' });
    }
    
    const multiplierValue = parseFloat(value);
    
    // Update game state - round has crashed
    currentGameState.isFlying = false;
    currentGameState.receivingLiveData = false;
    currentGameState.lastCrash = multiplierValue;
    currentGameState.lastUpdate = new Date().toISOString();
    
    // Get prediction before updating history
    const prediction = await getCombinedPrediction();

    // Update history
    multiplierHistory.push(multiplierValue);
    if (multiplierHistory.length > MAX_HISTORY) {
        multiplierHistory.shift();
    }

    // Broadcast new data (include roundId so clients can match)
    const roundId = currentGameState.roundId || Date.now();
    await broadcastNewData(multiplierValue, prediction.combined, false, roundId).catch(err => console.error(err));

    // Train ML model (run in background)
    if (multiplierHistory.length >= 10) {
        mlPredictor.train(multiplierHistory).catch(err => console.warn('ML train error:', err.message));
    }
    
    res.json({ success: true, value: multiplierValue });
});

app.post('/api/update-weights', (req, res) => {
    const { mlWeight: ml, statisticalWeight: stat } = req.body;
    if (ml !== undefined) mlWeight = Math.max(0, Math.min(1, ml));
    if (stat !== undefined) statisticalWeight = Math.max(0, Math.min(1, stat));
    res.json({ success: true, mlWeight, statisticalWeight });
});

// Get combined prediction from both models
async function getCombinedPrediction() {
    const statPrediction = statisticalPredictor.predict(multiplierHistory);
    const mlPrediction = await mlPredictor.predict(multiplierHistory);

    // Normalize weights
    const totalWeight = mlWeight + statisticalWeight;
    const normalizedMlWeight = mlWeight / totalWeight;
    const normalizedStatWeight = statisticalWeight / totalWeight;

    const combined = (mlPrediction * normalizedMlWeight) + (statPrediction * normalizedStatWeight);

    return {
        statistical: statPrediction,
        ml: mlPrediction,
        combined: parseFloat(combined.toFixed(2)),
        confidence: calculateConfidence(statPrediction, mlPrediction),
        timestamp: new Date().toISOString()
    };
}

function calculateConfidence(pred1, pred2) {
    const difference = Math.abs(pred1 - pred2);
    const maxDiff = 5; // Assume max reasonable difference
    const confidence = Math.max(0, 100 - (difference / maxDiff) * 100);
    return parseFloat(confidence.toFixed(1));
}

// Socket.io connection handling
io.on('connection', async (socket) => {
    console.log('Client connected:', socket.id);

    // Send current prediction on connect
    try {
        socket.emit('prediction', await getCombinedPrediction());
    } catch (err) {
        console.error('Error sending initial prediction:', err.message);
    }

    socket.on('disconnect', () => {
        console.log('Client disconnected:', socket.id);
    });

    // Handle live multiplier updates (while game is flying)
    socket.on('aviatorLive', async (data) => {
        if (data && data.value && data.roundId) {
            const value = parseFloat(data.value);
            if (!isNaN(value) && value > 0) {
                // Update current game state
                currentGameState.isFlying = true;
                currentGameState.receivingLiveData = true;
                currentGameState.liveMultiplier = value;
                currentGameState.roundId = data.roundId;
                currentGameState.lastUpdate = new Date().toISOString();
                
                // Stop simulation when receiving live data
                stopSimulation();
                
                // Broadcast live multiplier to all clients
                io.emit('liveMultiplier', {
                    value: value,
                    roundId: data.roundId,
                    timestamp: data.timestamp,
                    isFlying: true
                });
                // Also emit current prediction tagged with this roundId so UI and bot can align
                try {
                    const pred = await getCombinedPrediction();
                    io.emit('prediction', Object.assign({}, pred, { roundId: data.roundId }));
                } catch (err) {
                    // ignore prediction errors during live updates
                }
            }
        }
    });

    // Handle final crash result from Betika scraper
    socket.on('aviatorData', async (data) => {
        if (data && data.value) {
            const value = parseFloat(data.value);
            if (!isNaN(value) && value > 0) {
                // Update game state - round has crashed
                currentGameState.isFlying = false;
                currentGameState.receivingLiveData = false;
                currentGameState.lastCrash = value;
                currentGameState.liveMultiplier = null;
                currentGameState.lastUpdate = new Date().toISOString();
                
                // Get prediction before updating history
                const prediction = await getCombinedPrediction();

                // Update history with crash value
                multiplierHistory.push(value);
                if (multiplierHistory.length > MAX_HISTORY) {
                    multiplierHistory.shift();
                }

                // Broadcast new data (crash result) and include roundId
                const roundId = data.roundId || currentGameState.roundId || Date.now();
                await broadcastNewData(value, prediction.combined, true, roundId).catch(err => console.error(err));

                // Train ML model (run in background)
                if (multiplierHistory.length >= 10) {
                    mlPredictor.train(multiplierHistory).catch(err => console.warn('ML train error:', err.message));
                }
                
                // Schedule restart of simulation after a delay if no more live data
                setTimeout(() => {
                    if (!currentGameState.receivingLiveData) {
                        restartSimulation();
                    }
                }, 10000);
            }
        }
    });
});

// Broadcast new data to all connected clients
async function broadcastNewData(value, predictedValue, isCrash = false, roundId = null) {
    const dataPoint = {
        value,
        predictedValue,
        isCrash,
        roundId,
        created_at: new Date().toISOString()
    };

    io.emit('newData', dataPoint);
    try {
        const pred = await getCombinedPrediction();
        io.emit('prediction', Object.assign({}, pred, { roundId }));
    } catch (err) {
        console.error('Error broadcasting prediction:', err.message);
    }
}

// Start Betika data scraper as child process
function startDataScraper() {
    console.log('Starting Betika data scraper...');
    
    const scraperPath = path.join(__dirname, '..', 'betika-aviator', 'src', 'index.js');
    
    if (fs.existsSync(scraperPath)) {
        const scraper = spawn('node', [scraperPath], {
            cwd: path.join(__dirname, '..', 'betika-aviator'),
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { 
                ...process.env, 
                CHROME_ALREADY_RUNNING: 'true',
                SERVER_URL: `http://localhost:${PORT}`
            }
        });
        
        scraper.stdout.on('data', async (data) => {
            // Log raw scraper output
            console.log(`[Scraper]: ${data}`);
            try {
                await parseScraperOutput(data);
            } catch (err) {
                console.error('Error parsing scraper output:', err.message);
            }
        });
        
        scraper.stderr.on('data', (data) => {
            console.error(`[Scraper Error]: ${data}`);
        });
        
        scraper.on('close', (code) => {
            console.log(`Scraper process exited with code ${code}`);
            // Don't restart scraper - just use simulation
            console.log('Using simulation mode...');
            startSimulation();
        });
    } else {
        console.log('Scraper not found, using simulation mode');
        startSimulation();
    }
}

// Track simulation interval for stopping/starting
let simulationInterval = null;
let currentRoundInterval = null;

// Simulation mode for testing (generates realistic Aviator-like data)
// Simulates real Aviator game timing - rounds can last from seconds to over a minute
function startSimulation() {
    // Skip simulation if we are receiving live data from bot
    if (currentGameState.receivingLiveData) {
        console.log("[Server] Receiving live data from bot - skipping simulation");
        return;
    }
    
    // Already running simulation
    if (simulationInterval || currentRoundInterval) {
        console.log("[Server] Simulation already running");
        return;
    }
    
    console.log('Starting realistic Aviator simulation mode...');
    
    // Start the first round
    scheduleNextRound();
}

// Stop simulation completely
function stopSimulation() {
    if (currentRoundInterval) {
        clearInterval(currentRoundInterval);
        currentRoundInterval = null;
    }
    if (simulationInterval) {
        clearTimeout(simulationInterval);
        simulationInterval = null;
    }
    console.log("[Server] Simulation stopped");
}

// Restart simulation after a delay
function restartSimulation() {
    stopSimulation();
    setTimeout(() => {
        if (!currentGameState.receivingLiveData) {
            startSimulation();
        }
    }, 5000);
}

async function scheduleNextRound() {
    // Check if we should stop simulation due to receiving live data
    if (currentGameState.receivingLiveData) {
        console.log("[Server] Live data detected, stopping simulation");
        stopSimulation();
        return;
    }
    
    // Random delay before next round starts (5-15 seconds between rounds)
    const roundDelay = Math.random() * 10000 + 5000;
    
    simulationInterval = setTimeout(async () => {
        // Check again before starting next round
        if (currentGameState.receivingLiveData) {
            console.log("[Server] Live data detected, stopping simulation");
            stopSimulation();
            return;
        }
        
        await simulateGameRound();
        // Schedule the next round after this one completes
        scheduleNextRound();
    }, roundDelay);
}

async function simulateGameRound() {
    // Check if we should stop simulation due to receiving live data
    if (currentGameState.receivingLiveData) {
        console.log("[Server] Live data detected during simulation, stopping");
        stopSimulation();
        return;
    }
    
    // Determine crash point FIRST (before the round starts)
    // This simulates real Aviator behavior where the crash is determined at start
    const crashPoint = determineCrashPoint();
    
    console.log(`[Simulation] Starting new round, will crash at ${crashPoint}x`);
    
    // Update game state - round is flying
    currentGameState.isFlying = true;
    currentGameState.receivingLiveData = true;
    currentGameState.liveMultiplier = 1.00;
    currentGameState.roundId = Date.now();
    currentGameState.lastUpdate = new Date().toISOString();
    
    // Broadcast new round started
    io.emit('liveMultiplier', {
        value: 1.00,
        roundId: currentGameState.roundId,
        timestamp: new Date().toISOString(),
        isFlying: true
    });
    
    // Simulate multiplier increasing over time
    // In real Aviator, multiplier increases rapidly at first then slows down
    let currentMultiplier = 1.00;
    const updateInterval = 100; // Update every 100ms for smooth animation
    
    // Calculate how long until crash based on crash point
    // Higher crash points take longer (more exciting)
    const timeToCrash = calculateTimeToCrash(crashPoint);
    const totalUpdates = Math.floor(timeToCrash / updateInterval);
    
    let updateCount = 0;
    
    currentRoundInterval = setInterval(async () => {
        // Check if we should stop due to live data
        if (currentGameState.receivingLiveData) {
            clearInterval(currentRoundInterval);
            currentRoundInterval = null;
            stopSimulation();
            return;
        }
        
        updateCount++;
        
        // Calculate multiplier based on time progress
        // Use a curve that matches real Aviator behavior
        const progress = updateCount / totalUpdates;
        currentMultiplier = calculateMultiplier(progress, crashPoint);
        
        // Update live multiplier in game state
        currentGameState.liveMultiplier = currentMultiplier;
        currentGameState.lastUpdate = new Date().toISOString();
        
        // Broadcast live multiplier update
        io.emit('liveMultiplier', {
            value: parseFloat(currentMultiplier.toFixed(2)),
            roundId: currentGameState.roundId,
            timestamp: new Date().toISOString(),
            isFlying: true
        });
        
        // Check if round should crash
        if (updateCount >= totalUpdates) {
            clearInterval(currentRoundInterval);
            currentRoundInterval = null;
            await finalizeRound(crashPoint);
        }
    }, updateInterval);
}

function determineCrashPoint() {
    // Real Aviator crash distribution:
    // - ~30% crash at 1.00x-1.10x (very quick rounds)
    // - ~30% crash at 1.10x-2.00x
    // - ~25% crash at 2.00x-5.00x  
    // - ~10% crash at 5.00x-10.00x
    // - ~5% go above 10x
    
    const rand = Math.random();
    
    if (rand < 0.30) {
        // 30% - very quick crash
        return parseFloat((Math.random() * 0.10 + 1.00).toFixed(2));
    } else if (rand < 0.60) {
        // 30% - quick crash
        return parseFloat((Math.random() * 0.90 + 1.10).toFixed(2));
    } else if (rand < 0.85) {
        // 25% - medium
        return parseFloat((Math.random() * 3.00 + 2.00).toFixed(2));
    } else if (rand < 0.95) {
        // 10% - good run
        return parseFloat((Math.random() * 5.00 + 5.00).toFixed(2));
    } else {
        // 5% - big win
        return parseFloat((Math.random() * 20.00 + 10.00).toFixed(2));
    }
}

function calculateTimeToCrash(crashPoint) {
    // Real Aviator rounds typically last:
    // - Quick crashes (1.00-1.50x): 2-8 seconds
    // - Medium (1.50-3.00x): 5-20 seconds
    // - Good runs (3.00-10.00x): 10-45 seconds
    // - Big wins (10.00x+): 30-90+ seconds
    
    if (crashPoint <= 1.50) {
        return Math.random() * 6000 + 2000; // 2-8 seconds
    } else if (crashPoint <= 3.00) {
        return Math.random() * 15000 + 5000; // 5-20 seconds
    } else if (crashPoint <= 10.00) {
        return Math.random() * 35000 + 10000; // 10-45 seconds
    } else {
        return Math.random() * 60000 + 30000; // 30-90 seconds
    }
}

function calculateMultiplier(progress, crashPoint) {
    // Real Aviator multiplier growth is exponential-ish
    // Starts fast, then slows down as it gets higher
    // Using a modified exponential curve
    
    // Base growth - clamped to crash point
    let multiplier = 1 + Math.pow(progress, 0.7) * (crashPoint - 1);
    
    // Add small randomness but NEVER exceed crash point
    multiplier += (Math.random() - 0.5) * 0.01;
    
    // Clamp to valid range - never below 1.00 and never above crash point
    return Math.max(1.00, Math.min(multiplier, crashPoint - 0.01));
}

async function finalizeRound(crashPoint) {
    const value = crashPoint;
    
    console.log(`[Simulation] Round crashed at: ${value}x`);
    
    // Update game state - round has crashed
    currentGameState.isFlying = false;
    currentGameState.receivingLiveData = false;
    currentGameState.lastCrash = value;
    currentGameState.liveMultiplier = null;
    currentGameState.lastUpdate = new Date().toISOString();

    // Get prediction before updating history
    const prediction = await getCombinedPrediction();

    // Update history with crash value
    multiplierHistory.push(value);
    if (multiplierHistory.length > MAX_HISTORY) {
        multiplierHistory.shift();
    }

    // Broadcast crash result
    await broadcastNewData(value, prediction.combined, true).catch(err => console.error('Broadcast error:', err.message));

    // Train ML model periodically (background)
    if (multiplierHistory.length >= 10) {
        mlPredictor.train(multiplierHistory).catch(err => console.warn('ML train error:', err.message));
    }
}

// Parse output from Betika scraper and update history
async function parseScraperOutput(data) {
    // Expected format: timestamp,multiplier\n
    const lines = data.toString().trim().split('\n');
    const lastLine = lines[lines.length - 1];
    const parts = lastLine.split(',');

    if (parts.length >= 2) {
        const value = parseFloat(parts[1]);
        if (!isNaN(value) && value > 0) {
            // Update game state
            currentGameState.isFlying = false;
            currentGameState.receivingLiveData = false;
            currentGameState.lastCrash = value;
            currentGameState.lastUpdate = new Date().toISOString();
            
            multiplierHistory.push(value);
            if (multiplierHistory.length > MAX_HISTORY) {
                multiplierHistory.shift();
            }

            const prediction = await getCombinedPrediction();
            const roundId = currentGameState.roundId || Date.now();
            await broadcastNewData(value, prediction.combined, true, roundId).catch(err => console.error('Broadcast error:', err.message));
        }
    }
}

// Start server
const PORT = process.env.PORT || 3002;
server.listen(PORT, () => {
    console.log(`
╔═══════════════════════════════════════════════════════════╗
║         AVIATOR PREDICTION BOT - SERVER RUNNING           ║
╠═══════════════════════════════════════════════════════════╣
║  🌐 Web Dashboard: http://localhost:${PORT}                    ║
║  📊 API Endpoint:  http://localhost:${PORT}/api/prediction   ║
║  📈 History:      http://localhost:${PORT}/api/history       ║
╚═══════════════════════════════════════════════════════════╝
    `);
    
    // Try to start scraper, fall back to simulation
    startDataScraper();
});

module.exports = { app, server, io };
