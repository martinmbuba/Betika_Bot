const puppeteer = require('puppeteer');
const config = require('./util/config');
const logger = require('./util/logger');
const GameMonitor = require('./game/gameMonitor');
const BettingStrategy = require('./game/strategies');
const SyncManager = require('./util/syncManager');
const database = require('./database/database');
const readline = require('readline');

// Create readline interface for user input
const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
});

// Active game monitors (one per game page/tab)
const activeMonitors = [];

// SyncManager instance for real-time prediction updates
let syncManager = null;

// Function to get user input
const askQuestion = (query) => new Promise((resolve) => rl.question(query, resolve));

async function selectStrategy() {
    console.log('\nAvailable Strategies:');
    console.log('1. Conservative (Lower risk, smaller profits)');
    console.log('2. Moderate (Balanced risk and reward)');
    console.log('3. Aggressive (Higher risk, larger potential profits)');
    console.log('4. Custom (Define your own parameters)\n');

    const choice = await askQuestion('Select strategy (1-4): ');

    switch (choice) {
        case '1':
            return config.BETTING_STRATEGIES.CONSERVATIVE;
        case '2':
            return config.BETTING_STRATEGIES.MODERATE;
        case '3':
            return config.BETTING_STRATEGIES.AGGRESSIVE;
        case '4':
            return await customStrategySetup();
        default:
            logger.warn('Invalid choice, using Moderate strategy');
            return config.BETTING_STRATEGIES.MODERATE;
    }
}

async function customStrategySetup() {
    const strategy = {
        initialBet: parseFloat(await askQuestion('Initial bet amount: ')),
        maxBet: parseFloat(await askQuestion('Maximum bet amount: ')),
        minBet: parseFloat(await askQuestion('Minimum bet amount: ')),
        targetMultiplier: parseFloat(await askQuestion('Target multiplier (e.g., 1.5): ')),
        stopLoss: parseFloat(await askQuestion('Stop loss amount: ')),
        takeProfit: parseFloat(await askQuestion('Take profit amount: ')),
        martingaleMultiplier: parseFloat(await askQuestion('Martingale multiplier (e.g., 2): '))
    };

    // Validate inputs
    if (Object.values(strategy).some(isNaN)) {
        logger.error('Invalid input detected, using Moderate strategy');
        return config.BETTING_STRATEGIES.MODERATE;
    }

    return strategy;
}

async function initializeBrowser() {
    const browser = await puppeteer.launch({
        headless: false,
        defaultViewport: null, // Automatically adjust viewport
        args: ['--start-maximized'] // Start with maximized window
    });
    const page = await browser.newPage();
    page.setDefaultNavigationTimeout(config.NAVIGATION.TIMEOUT);
    return { browser, page };
}

async function navigateInitialPages(page) {
    await page.goto(config.NAVIGATION.BASE_URL);

    for (const [name, selector] of Object.entries(config.SELECTORS.INITIAL)) {
        try {
            await page.waitForSelector(selector, { timeout: config.NAVIGATION.TIMEOUT });
            await page.click(selector);
            logger.info(`Clicked ${name}`);
            // Add small delay between clicks
            await page.waitForTimeout(1000);
        } catch (error) {
            logger.error(`Failed to click ${name}: ${error.message}`);
            throw error;
        }
    }
}

async function handleNewTab(target, browser, strategyConfig) {
    if (target.type() === 'page') {
        const newPage = await target.page();
        if (newPage) {
            try {
                await newPage.waitForNavigation({ timeout: config.NAVIGATION.TIMEOUT });
                logger.info(`Navigated to game page: ${await newPage.url()}`);

                // Pass both page, config, and syncManager to GameMonitor constructor
                const gameMonitor = new GameMonitor(newPage, config, syncManager);

                // If you have a strategyConfig, update the strategy
                if (strategyConfig) {
                    gameMonitor.strategy = new BettingStrategy(strategyConfig);
                }

                // Track active monitors so we can update them with live predictions
                activeMonitors.push(gameMonitor);
                // Remove monitor when page closes
                newPage.on('close', () => {
                    const idx = activeMonitors.indexOf(gameMonitor);
                    if (idx !== -1) activeMonitors.splice(idx, 1);
                });

                // Setup page error handling
                newPage.on('error', error => {
                    logger.error(`Page error: ${error.message}`);
                });

                newPage.on('pageerror', error => {
                    logger.error(`Page error: ${error.message}`);
                });

                gameMonitor.startMonitoring();

                // Log strategy info
                logger.info('Strategy Configuration:');
                logger.info(`Initial Bet: ${strategyConfig.initialBet}`);
                logger.info(`Target Multiplier: ${strategyConfig.targetMultiplier}`);
                logger.info(`Stop Loss: ${strategyConfig.stopLoss}`);
                logger.info(`Take Profit: ${strategyConfig.takeProfit}`);
            } catch (error) {
                logger.error(`Error in new tab: ${error.message}`);
                await newPage.close();
            }
        }
    }
}

/**
 * Poll the prediction server and update active monitors' strategies.
 * Uses process.env.PREDICTION_SERVER if set, otherwise defaults to http://localhost:3000
 */
function startPredictionPolling(intervalMs = 3000) {
    const serverUrl = process.env.PREDICTION_SERVER || 'http://localhost:3000';
    setInterval(async () => {
        try {
            const res = await fetch(`${serverUrl}/api/prediction`);
            if (!res.ok) return;
            const prediction = await res.json();

            // Update each active monitor's strategy with the combined prediction
            activeMonitors.forEach((monitor) => {
                try {
                    if (monitor && monitor.strategy) {
                        // Update target multiplier so BetManager will cashout accordingly
                        monitor.strategy.targetMultiplier = prediction.combined || monitor.strategy.targetMultiplier;
                        // Optionally update average threshold
                        if (prediction.statistical) {
                            monitor.strategy.averageMultiplierThreshold = Math.max(1.0, prediction.statistical);
                        }
                    }
                } catch (err) {
                    logger.debug('Failed to apply prediction to monitor:', err.message);
                }
            });
        } catch (err) {
            // Ignore poll errors; server may be down temporarily
            logger.debug('Prediction poll error:', err.message);
        }
    }, intervalMs);
}

async function setupGracefulShutdown(browser) {
    const signals = ['SIGINT', 'SIGTERM', 'SIGQUIT'];

    signals.forEach(signal => {
        process.on(signal, async () => {
            logger.info(`Received ${signal}, shutting down gracefully...`);

            try {
                await browser.close();
                // database.disconnect();
                logger.info('Cleanup completed');
                rl.close();
                process.exit(0);
            } catch (error) {
                logger.error(`Error during shutdown: ${error.message}`);
                process.exit(1);
            }
        });
    });
}

async function main() {
    try {
        logger.info('Starting Aviator Bot...');

        // Initialize SyncManager for real-time prediction sync
        const serverUrl = process.env.PREDICTION_SERVER || 'http://localhost:3002';
        syncManager = new SyncManager(serverUrl);
        
        // Connect to prediction server
        await syncManager.connect().catch(err => {
            logger.warn('Could not connect to prediction server, using polling fallback');
        });
        logger.info('SyncManager initialized');

        // Determine strategy configuration
        let strategyConfig;
        if (process.env.AUTOMATED === 'true') {
            // Use environment-specified strategy or default to MODERATE
            const name = (process.env.STRATEGY || 'MODERATE').toUpperCase();
            strategyConfig = config.BETTING_STRATEGIES[name] || config.BETTING_STRATEGIES.MODERATE;
            logger.info(`Automated mode: using strategy ${name}`);
        } else {
            // Interactive selection
            strategyConfig = await selectStrategy();
            logger.info('Strategy selected, initializing bot...');
        }

        // Initialize database if needed
        // database.connect();

        // Allow headless mode via env var
        const headless = process.env.HEADLESS === 'true' ? true : false;
        // Initialize browser with headless option
        const { browser, page } = await (async () => {
            const browser = await puppeteer.launch({
                headless: headless,
                defaultViewport: null,
                args: headless ? ['--no-sandbox', '--disable-setuid-sandbox'] : ['--start-maximized']
            });
            const page = await browser.newPage();
            page.setDefaultNavigationTimeout(config.NAVIGATION.TIMEOUT);
            return { browser, page };
        })();
        logger.info('Browser initialized');

        // Setup graceful shutdown
        await setupGracefulShutdown(browser);

        await navigateInitialPages(page);

        // Setup new tab handling with selected strategy
        browser.on('targetcreated', (target) => handleNewTab(target, browser, strategyConfig));

        // Start polling the prediction server to drive bot decisions if in automated mode
        if (process.env.PREDICTION_POLL === 'true' || process.env.AUTOMATED === 'true') {
            startPredictionPolling(Number(process.env.PREDICTION_INTERVAL_MS) || 3000);
            logger.info('Started prediction polling');
        }

        // Set up cleanup
        setTimeout(async () => {
            await browser.close();
            // database.disconnect();
            logger.info('Bot shutdown completed');
            rl.close();
            process.exit(0);
        }, config.NAVIGATION.RUN_DURATION);

    } catch (error) {
        logger.error(`Bot initialization error: ${error.message}`);
        rl.close();
        process.exit(1);
    }
}

process.on('unhandledRejection', (reason, promise) => {
    logger.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

process.on('uncaughtException', (error) => {
    logger.error('Uncaught Exception:', error);
    process.exit(1);
});

main().then(() => {
    logger.info('Bot initialization completed');
}).catch(error => {
    logger.error(`Failed to start bot: ${error.message}`);
    process.exit(1);
});