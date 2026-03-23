// Aviator Prediction Bot - Frontend Script
const socket = io();

// Chart configuration
const chartElement = document.getElementById('lineChart').getContext('2d');

const chartData = {
    labels: [],
    datasets: [
        {
            label: 'Actual',
            data: [],
            borderColor: '#00d4aa',
            backgroundColor: 'rgba(0, 212, 170, 0.1)',
            borderWidth: 2,
            pointRadius: 3,
            pointBackgroundColor: '#00d4aa',
            tension: 0.3,
            fill: true
        },
        {
            label: 'Predicted',
            data: [],
            borderColor: '#6366f1',
            backgroundColor: 'rgba(99, 102, 241, 0.1)',
            borderWidth: 2,
            pointRadius: 3,
            pointBackgroundColor: '#6366f1',
            borderDash: [5, 5],
            tension: 0.3
        }
    ]
};

const lineChart = new Chart(chartElement, {
    type: 'line',
    data: chartData,
    options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: {
            intersect: false,
            mode: 'index'
        },
        scales: {
            x: {
                type: 'time',
                time: {
                    unit: 'second',
                    displayFormats: {
                        second: 'HH:mm:ss'
                    }
                },
                grid: {
                    color: 'rgba(255, 255, 255, 0.05)'
                },
                ticks: {
                    color: '#64748b',
                    maxTicksLimit: 10
                }
            },
            y: {
                beginAtZero: true,
                grid: {
                    color: 'rgba(255, 255, 255, 0.05)'
                },
                ticks: {
                    color: '#64748b',
                    callback: function(value) {
                        return value.toFixed(1) + 'x';
                    }
                }
            }
        },
        plugins: {
            legend: {
                labels: {
                    color: '#94a3b8',
                    usePointStyle: true,
                    padding: 20
                }
            },
            tooltip: {
                backgroundColor: '#1a2332',
                titleColor: '#f1f5f9',
                bodyColor: '#94a3b8',
                borderColor: '#2d3748',
                borderWidth: 1,
                padding: 12,
                displayColors: true,
                callbacks: {
                    label: function(context) {
                        return context.dataset.label + ': ' + context.parsed.y.toFixed(2) + 'x';
                    }
                }
            }
        }
    }
});

// State
let lastValue = null;
let currentPrediction = null;
let correctPredictions = 0;
let totalPredictions = 0;
let currentStreak = 0;
let isGameFlying = false;
let liveMultiplier = null;
const latestPredictions = [];
const MAX_PREDICTIONS = 20;

// Connection status
const connectionDot = document.getElementById('connectionDot');
const connectionText = document.getElementById('connectionText');

// Update the status display to show game state
function updateGameStatus(status) {
    const actualLabel = document.querySelector('.prediction-detail:nth-child(3) .prediction-detail-label');
    if (actualLabel) {
        if (status === 'flying') {
            actualLabel.textContent = 'Flying Now';
            actualLabel.style.color = '#00d4aa';
        } else if (status === 'crashed') {
            actualLabel.textContent = 'Last Crashed';
            actualLabel.style.color = '#ef4444';
        } else {
            actualLabel.textContent = 'Actual';
            actualLabel.style.color = '#64748b';
        }
    }
}

// Socket connection handlers
socket.on('connect', () => {
    console.log('Connected to server');
    connectionDot.classList.add('connected');
    connectionText.textContent = 'Connected';
});

socket.on('disconnect', () => {
    console.log('Disconnected from server');
    connectionDot.classList.remove('connected');
    connectionText.textContent = 'Disconnected';
});

// Handle new data from server
socket.on('newData', (dataPoint) => {
    const { value, predictedValue, created_at } = dataPoint;
    
    // Check if new value is different (new round)
    if (lastValue === null || lastValue !== value) {
        // Update chart with actual value
        const timestamp = new Date(created_at);
        chartData.labels.push(timestamp);
        chartData.datasets[0].data.push(value);
        
        // Keep chart manageable
        if (chartData.labels.length > 50) {
            chartData.labels.shift();
            chartData.datasets[0].data.shift();
            chartData.datasets[1].data.shift();
        }
        
        // If we had a prediction, evaluate it
        if (currentPrediction !== null) {
            const isCorrect = currentPrediction <= value;
            correctPredictions += isCorrect ? 1 : 0;
            totalPredictions++;
            
            if (isCorrect) {
                currentStreak++;
            } else {
                currentStreak = 0;
            }
            
            // Update prediction table
            latestPredictions.push({
                predicted: currentPrediction,
                actual: value,
                correct: isCorrect
            });
            
            if (latestPredictions.length > MAX_PREDICTIONS) {
                latestPredictions.shift();
            }
            
            updatePredictionTable();
            updateStats();
        }
        
        // Store current prediction for next round
        currentPrediction = predictedValue;
        
        // Add prediction to chart (shifted to match when prediction was made)
        chartData.datasets[1].data.push(predictedValue);
        
        // Update actual value display
        document.getElementById('actualValue').textContent = value.toFixed(2) + 'x';
        
        // Update chart
        lineChart.update();
    }
    
    lastValue = value;
});

// Handle prediction updates
socket.on('prediction', (prediction) => {
    // Update main prediction display
    const predictionElement = document.getElementById('predictionValue');
    predictionElement.innerHTML = prediction.combined.toFixed(2) + '<span style="font-size: 24px; color: var(--text-secondary);">x</span>';
    
    // Update component predictions
    document.getElementById('statisticalValue').textContent = prediction.statistical.toFixed(2) + 'x';
    document.getElementById('mlValue').textContent = prediction.ml.toFixed(2) + 'x';
    
    // Update confidence
    const confidence = prediction.confidence;
    document.getElementById('confidenceValue').textContent = confidence + '%';
    document.getElementById('confidenceFill').style.width = confidence + '%';
    
    // Update prediction value for next round comparison
    currentPrediction = prediction.combined;
});

// Handle live multiplier (while game is flying)
socket.on('liveMultiplier', (data) => {
    const { value, roundId } = data;
    
    // Update the actual value display to show current live multiplier
    document.getElementById('actualValue').textContent = value.toFixed(2) + 'x';
    
    // Optional: Add visual indicator that game is in progress
    const actualLabel = document.querySelector('#actualValue').parentElement;
    if (actualLabel) {
        actualLabel.querySelector('.prediction-detail-label').textContent = 'Flying Now';
    }
    
    console.log(`Live multiplier: ${value}x (Round: ${roundId})`);
});

// Update prediction table
function updatePredictionTable() {
    const tableBody = document.getElementById('predictionTableBody');
    
    if (latestPredictions.length === 0) {
        tableBody.innerHTML = `
            <tr>
                <td colspan="4" style="text-align: center; color: var(--text-muted);">
                    Waiting for data...
                </td>
            </tr>
        `;
        return;
    }
    
    tableBody.innerHTML = latestPredictions.slice().reverse().map((pred, index) => `
        <tr>
            <td>${latestPredictions.length - index}</td>
            <td>${pred.predicted.toFixed(2)}x</td>
            <td>${pred.actual.toFixed(2)}x</td>
            <td class="${pred.correct ? 'correct' : 'incorrect'}">
                ${pred.correct ? '✓ Correct' : '✗ Wrong'}
            </td>
        </tr>
    `).join('');
}

// Update statistics
function updateStats() {
    document.getElementById('totalRounds').textContent = totalPredictions;
    document.getElementById('streak').textContent = currentStreak;
    
    // Calculate accuracy
    const accuracy = totalPredictions > 0 ? (correctPredictions / totalPredictions) * 100 : 0;
    document.getElementById('accuracy').textContent = accuracy.toFixed(1) + '%';
}

// Clear history
function clearHistory() {
    chartData.labels = [];
    chartData.datasets[0].data = [];
    chartData.datasets[1].data = [];
    latestPredictions.length = 0;
    lastValue = null;
    currentPrediction = null;
    correctPredictions = 0;
    totalPredictions = 0;
    currentStreak = 0;
    
    lineChart.update();
    updatePredictionTable();
    updateStats();
    
    // Reset displays
    document.getElementById('actualValue').textContent = '-';
    document.getElementById('predictionValue').innerHTML = '<span class="loading"></span>';
}

// Weight slider handlers
document.getElementById('statWeight').addEventListener('input', function() {
    document.getElementById('statWeightValue').textContent = this.value + '%';
});

document.getElementById('mlWeight').addEventListener('input', function() {
    document.getElementById('mlWeightValue').textContent = this.value + '%';
});

// Update weights via API
async function updateWeights() {
    const statWeight = parseInt(document.getElementById('statWeight').value) / 100;
    const mlWeight = parseInt(document.getElementById('mlWeight').value) / 100;
    
    try {
        const response = await fetch('/api/update-weights', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                statisticalWeight: statWeight,
                mlWeight: mlWeight
            })
        });
        
        const result = await response.json();
        
        if (result.success) {
            // Show success feedback
            const btn = event.target;
            const originalText = btn.textContent;
            btn.textContent = 'Applied!';
            btn.style.background = 'var(--accent-success)';
            
            setTimeout(() => {
                btn.textContent = originalText;
                btn.style.background = '';
            }, 2000);
        }
    } catch (error) {
        console.error('Failed to update weights:', error);
    }
}

// Fetch initial data
async function fetchInitialData() {
    try {
        // Fetch prediction
        const predResponse = await fetch('/api/prediction');
        const prediction = await predResponse.json();
        
        if (prediction.combined) {
            document.getElementById('predictionValue').innerHTML = 
                prediction.combined.toFixed(2) + '<span style="font-size: 24px; color: var(--text-secondary);">x</span>';
            document.getElementById('statisticalValue').textContent = prediction.statistical.toFixed(2) + 'x';
            document.getElementById('mlValue').textContent = prediction.ml.toFixed(2) + 'x';
            document.getElementById('confidenceValue').textContent = prediction.confidence + '%';
            document.getElementById('confidenceFill').style.width = prediction.confidence + '%';
        }
        
        // Fetch stats
        const statsResponse = await fetch('/api/stats');
        const stats = await statsResponse.json();
        
        if (stats.totalRounds) {
            document.getElementById('totalRounds').textContent = stats.totalRounds;
            document.getElementById('avgMultiplier').textContent = stats.averageMultiplier.toFixed(2);
        }
        
    } catch (error) {
        console.error('Failed to fetch initial data:', error);
    }
}

// Submit manual crash value - for syncing real Betika data
async function submitManualCrash() {
    const input = document.getElementById('manualCrashValue');
    const statusDiv = document.getElementById('manualInputStatus');
    const value = parseFloat(input.value);
    
    if (!value || isNaN(value) || value < 1.00) {
        statusDiv.textContent = 'Please enter a valid crash value (>= 1.00)';
        statusDiv.style.color = 'var(--accent-danger)';
        return;
    }
    
    try {
        const response = await fetch('/api/manual-update', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ value: value })
        });
        
        const result = await response.json();
        
        if (result.success) {
            statusDiv.textContent = '✓ Added: ' + value + 'x';
            statusDiv.style.color = 'var(--accent-success)';
            input.value = ''; // Clear input
            
            // Refresh data
            fetchInitialData();
        } else {
            statusDiv.textContent = 'Error: ' + (result.error || 'Unknown error');
            statusDiv.style.color = 'var(--accent-danger)';
        }
    } catch (error) {
        statusDiv.textContent = 'Failed to submit: ' + error.message;
        statusDiv.style.color = 'var(--accent-danger)';
    }
}

// Allow Enter key to submit manual crash value
document.addEventListener('DOMContentLoaded', () => {
    const input = document.getElementById('manualCrashValue');
    if (input) {
        input.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') {
                submitManualCrash();
            }
        });
    }
});

// Initialize
fetchInitialData();
