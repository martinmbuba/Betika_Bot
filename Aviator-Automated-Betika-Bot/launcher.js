/**
 * Unified Launcher - Starts both Server and Bot in the same process
 * This ensures the aviator and predictor are perfectly synchronized
 */

const { spawn } = require('child_process');
const path = require('path');

console.log(`
╔═══════════════════════════════════════════════════════════╗
║         AVIATOR BOT - UNIFIED LAUNCHER                   ║
║         Starting Server and Bot Together                  ║
╚═══════════════════════════════════════════════════════════╝
`);

const serverProcess = spawn('node', ['server.js'], {
    cwd: __dirname,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: false
});

serverProcess.stdout.on('data', (data) => {
    const output = data.toString();
    console.log(`[Server]: ${output}`);
    
    // Once server is ready, start the bot
    if (output.includes('SERVER RUNNING') || output.includes('Web Dashboard')) {
        console.log('\n🚀 Server ready! Starting Bot...\n');
        startBot();
    }
});

serverProcess.stderr.on('data', (data) => {
    console.error(`[Server Error]: ${data}`);
});

let botProcess = null;

function startBot() {
    const automode = process.argv.includes('--automated') || process.env.AUTOMATED === 'true';
    
    const botArgs = automode ? ['index.js'] : ['index.js'];
    
        botProcess = spawn('node', botArgs, {
        cwd: __dirname,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
            ...process.env,
                AUTOMATED: automode ? 'true' : 'false',
                PREDICTION_POLL: 'true',
                PREDICTION_SERVER: 'http://localhost:3000'
        }
    });

    botProcess.stdout.on('data', (data) => {
        console.log(`[Bot]: ${data}`);
    });

    botProcess.stderr.on('data', (data) => {
        console.error(`[Bot Error]: ${data}`);
    });
}

// Handle graceful shutdown
process.on('SIGINT', () => {
    console.log('\nShutting down...');
    if (botProcess) botProcess.kill();
    serverProcess.kill();
    process.exit(0);
});

process.on('SIGTERM', () => {
    console.log('\nShutting down...');
    if (botProcess) botProcess.kill();
    serverProcess.kill();
    process.exit(0);
});
