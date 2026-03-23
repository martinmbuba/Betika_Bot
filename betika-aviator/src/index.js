import { getWSDebugUrl } from "./utils.js";
import betikaInit from "./betika.js";
import logger from "./logger.js";
import './ping.js'


// Hardcoded credentials for direct login
const BETIKA_PHONE = "0701274732";
const BETIKA_PASSWORD = "geneva11";

if (!BETIKA_PHONE || !BETIKA_PASSWORD){
    console.log(`ERROR: Phone and password not provided!`)
    console.log(`export BETIKA_PHONE="712345678" && export BETIKA_PASSWORD="4321abcd"`)
    process.exit(0)
}

const targetOrigin = 'https://www.betika.com/en-ke/'

logger.info('Initializing...')

let webSocketDebuggerUrl;
    try {
        webSocketDebuggerUrl = await getWSDebugUrl(targetOrigin);
        logger.info(`Discovered ws endpoint: ${webSocketDebuggerUrl}`);
    } catch (err) {
        logger.warn(`No remote debugger found for ${targetOrigin}, launching a local browser via Puppeteer: ${err.message}`);
        // Dynamic import and launch Puppeteer to ensure we attach to a real page target
        const puppeteer = await import('puppeteer');
        const browser = await puppeteer.launch({ headless: false, defaultViewport: null, args: ['--start-maximized','--remote-debugging-port=9222'] });
        const page = await browser.newPage();
        await page.goto(targetOrigin, { waitUntil: 'networkidle2' });
        // Wait briefly for the remote debugger json endpoint to list the new page
        await new Promise((r) => setTimeout(r, 1000));
        // Now ask getWSDebugUrl to return the page-level websocket debugger URL
                webSocketDebuggerUrl = await getWSDebugUrl(targetOrigin);
                logger.info(`After launching Puppeteer, discovered ws endpoint: ${webSocketDebuggerUrl}`);
}

betikaInit(webSocketDebuggerUrl, {
        phone: BETIKA_PHONE,
        password: BETIKA_PASSWORD
})
