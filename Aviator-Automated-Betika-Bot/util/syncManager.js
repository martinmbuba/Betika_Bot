const ioClient = require('socket.io-client');
const http = require('http');
const logger = require('./logger');

class SyncManager {
    constructor(serverUrl = null) {
        // Default to port 3002 to match main server
        this.serverUrl = serverUrl || process.env.PREDICTION_SERVER || 'http://localhost:3002';
        this.wsUrl = this.serverUrl.replace('http', 'ws');
        this.socket = null;
        this.isConnected = false;
        this.reconnectAttempts = 0;
        this.maxReconnectAttempts = 5;
        this.reconnectDelay = 3000;
        
        // Data synchronization
        this.currentPrediction = null;
        this.liveMultiplier = null;
        this.isFlying = false;
        this.lastCrash = null;
        this.predictionConfidence = 0;
        
        // Callbacks
        this.onPredictionUpdate = null;
        this.onLiveMultiplierUpdate = null;
        this.onGameCrash = null;
        this.onConnectionChange = null;
        
        // HTTP fallback for REST API
        this.baseUrl = this.serverUrl;
    }

    /**
     * Connect to prediction server via socket.io-client
     */
    connect() {
        return new Promise((resolve, reject) => {
            try {
                // Use socket.io-client for reliable event handling
                this.socket = ioClient(this.serverUrl, {
                    reconnection: true,
                    reconnectionAttempts: 10,
                    reconnectionDelay: 1000
                });

                this.socket.on('connect', () => {
                    logger.info(`[SyncManager] Connected to prediction server: ${this.serverUrl}`);
                    this.isConnected = true;
                    this.reconnectAttempts = 0;
                    if (this.onConnectionChange) this.onConnectionChange(true);
                    this.fetchInitialData();
                    resolve();
                });

                this.socket.on('disconnect', (reason) => {
                    logger.info('[SyncManager] socket.io disconnected: ' + reason);
                    this.isConnected = false;
                    if (this.onConnectionChange) this.onConnectionChange(false);
                    this.attemptReconnect();
                });

                this.socket.on('connect_error', (err) => {
                    logger.warn('[SyncManager] socket.io connect_error: ' + err.message);
                });

                // Relevant events from server
                this.socket.on('prediction', (prediction) => {
                    this.currentPrediction = prediction.combined;
                    this.predictionConfidence = prediction.confidence;
                    if (this.onPredictionUpdate) this.onPredictionUpdate(prediction);
                });

                this.socket.on('newData', (data) => {
                    this.lastCrash = data.value;
                    if (this.onGameCrash) this.onGameCrash(data);
                });

                this.socket.on('liveMultiplier', (data) => {
                    this.liveMultiplier = data.value;
                    this.isFlying = data.isFlying || false;
                    if (this.onLiveMultiplierUpdate) this.onLiveMultiplierUpdate(data);
                });

            } catch (error) {
                logger.warn(`[SyncManager] Connection failed: ${error.message}, using HTTP fallback`);
                this.startHttpPolling();
                resolve();
            }
        });
    }

    /**
     * Handle incoming WebSocket messages
     */
    handleMessage(data) {
        try {
            // Message handling is now handled via socket.io listeners in connect().
            // This method is retained for compatibility but not used.
        } catch (error) {
            // Silently ignore parse errors for non-JSON messages
            // logger.debug(`[SyncManager] Message parse error: ${error.message}`);
        }
    }

    /**
     * Fetch initial data via REST API
     */
    async fetchInitialData() {
        try {
            // Fetch current prediction
            const prediction = await this.httpGet('/api/prediction');
            if (prediction) {
                this.currentPrediction = prediction.combined;
                this.predictionConfidence = prediction.confidence;
                if (this.onPredictionUpdate) {
                    this.onPredictionUpdate(prediction);
                }
            }

            // Fetch game state
            const gameState = await this.httpGet('/api/game-state');
            if (gameState) {
                this.liveMultiplier = gameState.liveMultiplier;
                this.isFlying = gameState.isFlying;
                this.lastCrash = gameState.lastCrash;
            }

            logger.info('[SyncManager] Initial data fetched successfully');
        } catch (error) {
            logger.warn(`[SyncManager] Failed to fetch initial data: ${error.message}`);
        }
    }

    /**
     * Start HTTP polling as fallback
     */
    startHttpPolling(intervalMs = 1000) {
        logger.info('[SyncManager] Using HTTP polling fallback');
        
        // Poll for predictions more frequently
        setInterval(async () => {
            try {
                const prediction = await this.httpGet('/api/prediction');
                if (prediction && prediction.combined !== this.currentPrediction) {
                    this.currentPrediction = prediction.combined;
                    this.predictionConfidence = prediction.confidence;
                    if (this.onPredictionUpdate) {
                        this.onPredictionUpdate(prediction);
                    }
                }
            } catch (error) {
                // Ignore polling errors
            }
        }, intervalMs);

        // Poll for game state
        setInterval(async () => {
            try {
                const gameState = await this.httpGet('/api/game-state');
                if (gameState) {
                    const wasFlying = this.isFlying;
                    this.liveMultiplier = gameState.liveMultiplier;
                    this.isFlying = gameState.isFlying;
                    
                    // Detect crash
                    if (wasFlying && !this.isFlying && gameState.lastCrash !== this.lastCrash) {
                        this.lastCrash = gameState.lastCrash;
                        if (this.onGameCrash) {
                            this.onGameCrash({ value: this.lastCrash, isCrash: true });
                        }
                    }
                    
                    // Live multiplier update
                    if (this.isFlying && this.liveMultiplier !== undefined) {
                        if (this.onLiveMultiplierUpdate) {
                            this.onLiveMultiplierUpdate({
                                value: this.liveMultiplier,
                                isFlying: this.isFlying,
                                roundId: gameState.roundId
                            });
                        }
                    }
                }
            } catch (error) {
                // Ignore polling errors
            }
        }, 500); // Check game state every 500ms
    }

    /**
     * Send multiplier update to server
     */
    async sendMultiplierUpdate(multiplier) {
        try {
            await this.httpPost('/api/manual-update', { value: multiplier, isLive: true });
            logger.debug(`[SyncManager] Sent live multiplier: ${multiplier}x`);
        } catch (error) {
            logger.debug(`[SyncManager] Failed to send multiplier: ${error.message}`);
        }
    }

    /**
     * HTTP GET request helper
     */
    httpGet(endpoint) {
        return new Promise((resolve, reject) => {
            const url = new URL(endpoint, this.baseUrl);
            http.get(url, (res) => {
                let data = '';
                res.on('data', chunk => data += chunk);
                res.on('end', () => {
                    try {
                        resolve(JSON.parse(data));
                    } catch (e) {
                        reject(e);
                    }
                });
            }).on('error', reject);
        });
    }

    /**
     * HTTP POST request helper
     */
    httpPost(endpoint, body) {
        return new Promise((resolve, reject) => {
            const url = new URL(endpoint, this.baseUrl);
            const data = JSON.stringify(body);
            
            const options = {
                hostname: url.hostname,
                port: url.port || 3002,
                path: url.pathname,
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Content-Length': data.length
                }
            };

            const req = http.request(options, (res) => {
                let responseData = '';
                res.on('data', chunk => responseData += chunk);
                res.on('end', () => {
                    try {
                        resolve(JSON.parse(responseData));
                    } catch (e) {
                        resolve({ success: true });
                    }
                });
            });

            req.on('error', reject);
            req.write(data);
            req.end();
        });
    }

    /**
     * Attempt to reconnect
     */
    attemptReconnect() {
        if (this.reconnectAttempts >= this.maxReconnectAttempts) {
            logger.warn('[SyncManager] Max reconnect attempts reached, using HTTP polling');
            this.startHttpPolling();
            return;
        }

        this.reconnectAttempts++;
        logger.info(`[SyncManager] Reconnecting in ${this.reconnectDelay}ms (attempt ${this.reconnectAttempts})`);
        
        setTimeout(() => {
            this.connect().catch(() => {});
        }, this.reconnectDelay);
    }

    /**
     * Get current prediction
     */
    getPrediction() {
        return {
            value: this.currentPrediction,
            confidence: this.predictionConfidence
        };
    }

    /**
     * Get live multiplier
     */
    getLiveMultiplier() {
        return {
            value: this.liveMultiplier,
            isFlying: this.isFlying
        };
    }

    /**
     * Check if connected
     */
    isConnectedToServer() {
        return this.isConnected;
    }

    /**
     * Close connection
     */
    disconnect() {
        if (this.ws) {
            this.ws.close();
            this.ws = null;
        }
        this.isConnected = false;
    }
}

module.exports = SyncManager;
