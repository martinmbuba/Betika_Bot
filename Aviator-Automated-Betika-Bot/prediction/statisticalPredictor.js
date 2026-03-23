/**
 * Statistical Prediction Module
 * Uses various statistical methods to predict Aviator multipliers
 */

class StatisticalPredictor {
    constructor() {
        this.name = 'Statistical Predictor';
    }

    /**
     * Simple Moving Average
     * @param {number[]} history - Array of past multipliers
     * @param {number} window - Number of periods to average
     * @returns {number} Predicted value
     */
    movingAverage(history, window = 5) {
        if (history.length === 0) return 1.00;
        if (history.length < window) window = history.length;
        
        const recent = history.slice(-window);
        const sum = recent.reduce((a, b) => a + b, 0);
        return sum / window;
    }

    /**
     * Exponential Moving Average
     * Gives more weight to recent data
     */
    exponentialMovingAverage(history, window = 5, alpha = 0.3) {
        if (history.length === 0) return 1.00;
        if (history.length === 1) return history[0];

        let ema = history[0];
        const periods = Math.min(window, history.length);
        
        for (let i = 1; i < periods; i++) {
            ema = alpha * history[i] + (1 - alpha) * ema;
        }
        
        return ema;
    }

    /**
     * Weighted Moving Average
     * More recent values get higher weights
     */
    weightedMovingAverage(history, window = 5) {
        if (history.length === 0) return 1.00;
        
        const periods = Math.min(window, history.length);
        const recent = history.slice(-periods);
        
        let weightedSum = 0;
        let weightSum = 0;
        
        for (let i = 0; i < periods; i++) {
            const weight = i + 1; // Linear weights: 1, 2, 3, 4, 5
            weightedSum += recent[i] * weight;
            weightSum += weight;
        }
        
        return weightedSum / weightSum;
    }

    /**
     * Linear Regression
     * Finds trend line through historical data
     */
    linearRegression(history, window = 10) {
        if (history.length < 2) return history.length === 1 ? history[0] : 1.00;
        
        const periods = Math.min(window, history.length);
        const recent = history.slice(-periods);
        
        // X-axis: time periods (0, 1, 2, ...)
        // Y-axis: multiplier values
        const n = recent.length;
        let sumX = 0, sumY = 0, sumXY = 0, sumX2 = 0;
        
        for (let i = 0; i < n; i++) {
            sumX += i;
            sumY += recent[i];
            sumXY += i * recent[i];
            sumX2 += i * i;
        }
        
        // Calculate slope (m) and intercept (b)
        const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
        const intercept = (sumY - slope * sumX) / n;
        
        // Predict next value (at x = n)
        const prediction = slope * n + intercept;
        
        return Math.max(1.00, prediction); // Can't go below 1.00
    }

    /**
     * Mean Reversion
     * Predicts return to average after extreme values
     */
    meanReversion(history, window = 20, threshold = 1.5) {
        if (history.length < window) return this.movingAverage(history);
        
        const avg = this.movingAverage(history, window);
        const recent = history[history.length - 1];
        
        // If recent value is significantly above average, predict decrease
        // If significantly below, predict increase
        const deviation = recent - avg;
        const prediction = avg + (deviation * 0.3); // Partial reversion
        
        return Math.max(1.00, prediction);
    }

    /**
     * Momentum-based prediction
     * Uses rate of change to predict continuation
     */
    momentum(history, window = 5) {
        if (history.length < window) return this.movingAverage(history);
        
        const recent = history.slice(-window);
        
        // Calculate average momentum (rate of change)
        let momentum = 0;
        for (let i = 1; i < recent.length; i++) {
            momentum += recent[i] - recent[i-1];
        }
        momentum /= (recent.length - 1);
        
        // Apply momentum to last value
        const prediction = recent[recent.length - 1] + momentum;
        
        return Math.max(1.00, prediction);
    }

    /**
     * Combine multiple statistical methods
     * Uses weighted average of different approaches
     */
    predict(history) {
        if (history.length === 0) return 1.00;
        if (history.length < 3) return history[history.length - 1];

        // Get predictions from different methods
        const predictions = {
            ma: this.movingAverage(history, 5),
            ema: this.exponentialMovingAverage(history, 5),
            wma: this.weightedMovingAverage(history, 5),
            regression: this.linearRegression(history, 10),
            momentum: this.momentum(history)
        };

        // Calculate weights based on recency
        // More recent methods get higher weight
        const weights = {
            ma: 0.15,
            ema: 0.20,
            wma: 0.25,
            regression: 0.25,
            momentum: 0.15
        };

        // Calculate weighted average
        let combinedPrediction = 0;
        let totalWeight = 0;

        for (const [method, value] of Object.entries(predictions)) {
            combinedPrediction += value * weights[method];
            totalWeight += weights[method];
        }

        combinedPrediction /= totalWeight;

        // Apply bounds
        combinedPrediction = Math.max(1.00, Math.min(10.00, combinedPrediction));

        // Round to 2 decimal places
        return parseFloat(combinedPrediction.toFixed(2));
    }

    /**
     * Get confidence level based on data quality
     */
    getConfidence(history) {
        if (history.length < 5) return 20;
        if (history.length < 10) return 40;
        if (history.length < 20) return 60;
        if (history.length < 50) return 80;
        return 90;
    }
}

module.exports = StatisticalPredictor;

