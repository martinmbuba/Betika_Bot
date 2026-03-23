/**
 * Machine Learning Prediction Module
 * Uses TensorFlow.js for time series prediction
 */

class MLPredictor {
    constructor() {
        this.tf = null;
        this.model = null;
        this.isInitialized = false;
        this.name = 'ML Predictor';
        this.trainingHistory = [];
        this.init();
    }

    async init() {
        try {
            // Prefer the native Node backend for performance if available
            try {
                this.tf = require('@tensorflow/tfjs-node');
                // tfjs-node registers the 'tensorflow' backend automatically
                console.log('Using @tensorflow/tfjs-node backend');
            } catch (e) {
                this.tf = require('@tensorflow/tfjs');
                console.log('Using @tensorflow/tfjs (JS) backend');
            }
            await this.buildModel();
            this.isInitialized = true;
            console.log('ML Predictor initialized successfully');
        } catch (error) {
            console.warn('TensorFlow.js not available, using fallback:', error.message);
            this.isInitialized = false;
        }
    }

    /**
     * Build a simple LSTM-like model for sequence prediction
     */
    async buildModel() {
        if (!this.tf) return;

        this.model = this.tf.sequential();

        // Input layer - sequences of 10 values
        this.model.add(this.tf.layers.dense({
            units: 32,
            inputShape: [10],
            activation: 'relu'
        }));

        // Hidden layer
        this.model.add(this.tf.layers.dense({
            units: 16,
            activation: 'relu'
        }));

        // Output layer - single prediction
        this.model.add(this.tf.layers.dense({
            units: 1
        }));

        // Compile the model
        this.model.compile({
            optimizer: this.tf.train.adam(0.01),
            loss: 'meanSquaredError'
        });

        console.log('ML Model built and compiled');
    }

    /**
     * Normalize data to 0-1 range
     */
    normalize(data, min = 1, max = 10) {
        return data.map(val => (val - min) / (max - min));
    }

    /**
     * Denormalize prediction back to original scale
     */
    denormalize(value, min = 1, max = 10) {
        return value * (max - min) + min;
    }

    /**
     * Prepare sequences for training
     */
    createSequences(data, seqLength = 10) {
        const xs = [];
        const ys = [];

        for (let i = 0; i < data.length - seqLength; i++) {
            xs.push(data.slice(i, i + seqLength));
            ys.push(data[i + seqLength]);
        }

        return { xs, ys };
    }

    /**
     * Train the model on historical data
     */
    async train(history) {
        if (!this.isInitialized || !this.model || history.length < 20) {
            return this.fallbackPredict(history);
        }

        try {
            // Prepare training data
            const normalizedData = this.normalize(history);
            const { xs, ys } = this.createSequences(normalizedData, 10);

            if (xs.length < 5) {
                return this.fallbackPredict(history);
            }

            // Convert to tensors
            const xTensor = this.tf.tensor2d(xs);
            const yTensor = this.tf.tensor2d(ys, [ys.length, 1]);

            // Train the model
            await this.model.fit(xTensor, yTensor, {
                epochs: 50,
                batchSize: Math.min(32, xs.length),
                shuffle: true,
                verbose: 0
            });

            // Clean up tensors
            xTensor.dispose();
            yTensor.dispose();

            console.log('ML Model trained on', history.length, 'data points');
        } catch (error) {
            console.warn('Training error:', error.message);
        }
    }

    /**
     * Make prediction using the trained model
     */
    async predict(history) {
        if (!this.isInitialized || !this.model || history.length < 10) {
            return this.fallbackPredict(history);
        }

        try {
            // Get last 10 values for prediction
            const recentData = history.slice(-10);
            const normalizedData = this.normalize(recentData);

            // Create input tensor
            const inputTensor = this.tf.tensor2d([normalizedData]);
            
            // Make prediction
            const prediction = this.model.predict(inputTensor);
            const predValue = await prediction.data();

            // Denormalize
            let result = this.denormalize(predValue[0]);

            // Clean up
            inputTensor.dispose();
            prediction.dispose();

            // Apply bounds
            result = Math.max(1.00, Math.min(10.00, result));

            return parseFloat(result.toFixed(2));
        } catch (error) {
            console.warn('Prediction error:', error.message);
            return this.fallbackPredict(history);
        }
    }

    /**
     * Fallback prediction when ML is not available
     * Uses exponential smoothing
     */
    fallbackPredict(history) {
        if (history.length === 0) return 1.00;
        if (history.length < 3) return history[history.length - 1];

        const alpha = 0.3;
        let prediction = history[0];

        for (let i = 1; i < history.length; i++) {
            prediction = alpha * history[i] + (1 - alpha) * prediction;
        }

        // Adjust based on trend
        const recent = history.slice(-5);
        const trend = recent[recent.length - 1] - recent[0];
        
        // Apply dampened trend
        prediction += trend * 0.5;

        return Math.max(1.00, parseFloat(prediction.toFixed(2)));
    }

    /**
     * Get model accuracy based on recent predictions
     */
    async getAccuracy(history) {
        if (history.length < 20) return 0;

        // Calculate accuracy based on how often actual was <= predicted
        // (Conservative prediction - predicting it won't crash higher)
        let correct = 0;
        const window = Math.min(20, Math.floor(history.length / 2));

        for (let i = 10; i < history.length - 1; i++) {
            const predicted = await this.predict(history.slice(0, i + 1));
            const actual = history[i + 1];

            if (predicted >= actual) {
                correct++;
            }
        }

        return parseFloat(((correct / window) * 100).toFixed(1));
    }
}

module.exports = MLPredictor;

