import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import CDP from "chrome-remote-interface";
import {DateTime} from "luxon";
import * as cheerio from 'cheerio';

import { getWSDebugUrl } from "./utils.js";
import logger from "./logger.js";
import io from "socket.io-client";

const meta = {
  lastUpdatedAt: null,
  outputfile: null,
  target: null,
  closeClient: null,
  socket: null,
  currentRoundId: null,
  lastMultiplier: null,
  isFlying: false,
  crashValues: [] // Store crash values for batch sending
}

// Connect to prediction server
function connectToServer() {
  const serverUrl = process.env.SERVER_URL || 'http://localhost:3002';
    
    try {
        meta.socket = io(serverUrl, {
            reconnection: true,
            reconnectionDelay: 1000,
            reconnectionAttempts: 10
        });

        meta.socket.on('connect', () => {
            logger.info(`Connected to prediction server: ${serverUrl}`);
        });

        meta.socket.on('disconnect', () => {
            logger.warn('Disconnected from prediction server');
        });

        meta.socket.on('connect_error', (error) => {
            logger.error(`Server connection error: ${error.message}`);
        });
    } catch (error) {
        logger.warn(`Could not connect to server: ${error.message}`);
    }
}

// Send live multiplier to server (while game is flying)
function sendLiveMultiplier(value, roundId) {
    if (meta.socket && meta.socket.connected) {
        meta.socket.emit('aviatorLive', {
            value: value,
            roundId: roundId,
            isFlying: true,
            timestamp: DateTime.now().toISO()
        });
    }
}

// Send final crash result to server
function sendCrashResult(value, roundId) {
    if (meta.socket && meta.socket.connected) {
        meta.socket.emit('aviatorData', {
            value: value,
            roundId: roundId,
            isFlying: false,
            timestamp: DateTime.now().toISO()
        });
        logger.info(`Sent crash result to server: ${value}x (Round: ${roundId})`);
    } else {
        logger.warn('Socket not connected, cannot send crash result');
    }
}

// Send crash data to prediction server via HTTP as fallback
async function sendDataToServer(multiplierValue) {
  const serverUrl = process.env.SERVER_URL || 'http://localhost:3002';
    
    // Try socket first (if connected)
    if (meta.socket && meta.socket.connected) {
        // Already handled via sendCrashResult
        return;
    }
    
    // Fallback: Send via HTTP API
    try {
        const response = await fetch(`${serverUrl}/api/manual-update`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                value: multiplierValue,
                timestamp: DateTime.now().toISO()
            })
        });
        
        if (response.ok) {
            logger.info(`Sent crash data to server via HTTP: ${multiplierValue}x`);
        } else {
            logger.warn(`Server returned error: ${response.status}`);
        }
    } catch (error) {
        logger.error(`Failed to send data to server: ${error.message}`);
    }
}

export default async function betikaInit(target, auth) {
  logger.info(`Attempting to connect CDP client to target: ${target}`);

  // If the discovered websocket debugger URL is a browser-level endpoint
  // (contains /devtools/browser/) it does not expose the Runtime domain.
  // In that case prefer connecting via Puppeteer and using page APIs.
  if (String(target).includes('/devtools/browser/')) {
    logger.warn('Detected browser-level devtools endpoint; using Puppeteer page-based fallback');
    try {
      const puppeteer = await import('puppeteer');
      const browser = await puppeteer.connect({ browserWSEndpoint: target });

      // Find or open the Betika page
      let page = null;
      const pages = await browser.pages();
      for (const p of pages) {
        const url = p.url();
        if (url && url.includes('betika.com')) {
          page = p;
          break;
        }
      }
      if (!page) {
        page = await browser.newPage();
        await page.goto('https://www.betika.com/en-ke/', { waitUntil: 'networkidle2' });
      }

      // Connect to prediction server
      connectToServer();

      // Attempt login via page
      await loginWithPage(page, auth.phone, auth.password);
      // Start polling the page for multiplier updates
      startPagePolling(page);

      process.on('exit', async () => {
        logger.info('Shutting down Puppeteer connection...');
        if (meta.socket) meta.socket.disconnect();
        try { await browser.disconnect(); } catch (e) {}
      });
      return;
    } catch (err) {
      logger.error(`Puppeteer fallback failed: ${err.message}`);
      // continue to attempt CDP attach below as last resort
    }
  }

  let client;
  try {
    client = await CDP({ target });

    // Enable required domains
    const { Runtime, DOM } = client;

    await login(Runtime, auth.phone, auth.password);

    // Connect to prediction server
    connectToServer();

    process.on("exit", async () => {
      logger.info('Shutting down...')
      await logout(Runtime)
      if (meta.socket) {
          meta.socket.disconnect();
      }
      try { await client.close(); } catch (e) {}
    });

    await new Promise((resolve) => setTimeout(resolve, Math.random() * 5*1000));

    await avt(Runtime);
    return;
  } catch (err) {
    logger.warn(`CDP attach/login failed (${err.message}). Falling back to Puppeteer page-based scraping.`);
  }
}

async function login(Runtime, phone, password) {
  let result;

  const loginBtnSelector =
    "body > div.app > div.desktop-layout > header > div.topnav.top > div.topnav__right > div.top-session-button__container > a.top-session-button.button.button__secondary.outline.link";
  result = await Runtime.evaluate({
    expression: `document.querySelector('${loginBtnSelector}').click()`,
  });
  result.subtype == "error" && new Error(result.description);
  await new Promise((resolve) => setTimeout(resolve, Math.random() * 10000));

  const phoneInputSelector =
    "body > div.app > div.desktop-layout > div.desktop-layout__content > div.desktop-layout__content__center > div > div > div.session__form > div.input__container.session__form__input.session__form__phone > input";
  result = await Runtime.evaluate({
    expression: `document.querySelector('${phoneInputSelector}').value = '${phone}'`,
  });
  result.subtype == "error" && new Error(result.description);
  await new Promise((resolve) => setTimeout(resolve, Math.random() * 10000));

  const passwordInputSelector =
    "body > div.app > div.desktop-layout > div.desktop-layout__content > div.desktop-layout__content__center > div > div > div.session__form > div.session__form__password__container > div > input";
  result = await Runtime.evaluate({
    expression: `document.querySelector('${passwordInputSelector}').value = '${password}'`,
  });
  result.subtype == "error" && new Error(result.description);
  await new Promise((resolve) => setTimeout(resolve, Math.random() * 10000));

  const submitFormSelector =
    "body > div.app > div.desktop-layout > div.desktop-layout__content > div.desktop-layout__content__center > div > div > div.session__form > div.session__form__button__container > button";
  result = await Runtime.evaluate({
    expression: `document.querySelector('${submitFormSelector}').click()`,
  });
  result.subtype == "error" && new Error(result.description);

  logger.info('Logged In.')
}

async function logout(Runtime) {
  let result;

  const profileSelector =
    "body > div.app > div.desktop-layout > header > div.topnav.top > div.topnav__right > div.topnav__session__links.visible-desktop > a:nth-child(3) > svg";
  result = await Runtime.evaluate({
    expression: `document.querySelector('${profileSelector}').click()`,
  });
  result.subtype == "error" && new Error(result.description);

  const logoutBtnSelector =
    "body > div.app > div.desktop-layout > div.desktop-layout__content > div.desktop-layout__content__center > div > div > div.overlay-menu__strocked-card.account__section__support > button";
  result = await Runtime.evaluate({
    expression: `document.querySelector('${logoutBtnSelector}').click()`,
  });
  result.subtype == "error" && new Error(result.description);

  logger.info('Logged Out.')
}

async function avt(Runtime1) {
  let result;

  const avtBtnSelector =
    "body > div.app > div.desktop-layout > header > div.nav__container > div > a:nth-child(5)";
  result = await Runtime1.evaluate({
    expression: `document.querySelector('${avtBtnSelector}').click()`,
  });
  result.subtype == "error" && new Error(result.description);
  logger.info('Opened avt.')

  setInterval(async () => {
    if (
      !meta.target ||
      !meta.lastUpdatedAt ||
      (DateTime.now() - meta.lastUpdatedAt) >= 10 * 60 * 1000 // 10mins
    ) {
      // For real Betika site, acquire a CDP target for the Betika origin.
      // Using the Betika site ensures we attach to the live Aviator embedded on Betika.
      meta.target = await getWSDebugUrl("https://www.betika.com/en-ke/");
      
      // Create output directory if it doesn't exist
      if (!existsSync('output')) {
          mkdirSync('output', { recursive: true });
      }
      
      meta.outputfile = `output/${DateTime.now().toFormat(
        "yyyyMMddHHmm"
      )}_avtoutput.txt`;

      logger.info('Trying to acquire avt target...')
      attachAvt(meta.target, meta.outputfile, meta);
      meta.lastUpdatedAt = DateTime.now();
  
      logger.info(`Target acquired url=${meta.target}`);
    }
    logger.info('Everything is alright.')
  }, 1*60*1000);//1min
}

async function attachAvt(target, outputfile, m) {
  // If the target is a browser-level endpoint, connect via Puppeteer and use page-based polling
  if (String(target).includes('/devtools/browser/')) {
    try {
      const puppeteer = await import('puppeteer');
      const browser = await puppeteer.connect({ browserWSEndpoint: target });
      let page = null;
      const pages = await browser.pages();
      for (const p of pages) {
        const url = p.url();
        if (url && url.includes('betika.com')) {
          page = p;
          break;
        }
      }
      if (!page) {
        page = await browser.newPage();
        await page.goto('https://www.betika.com/en-ke/', { waitUntil: 'networkidle2' });
      }
      // Start page-based polling which will emit live and crash events
      startPagePolling(page);
      return;
    } catch (e) {
      logger.error(`Puppeteer attach failed: ${e.message}`);
      // fallback to attempting CDP attach below
    }
  }

  const client = await CDP({
    target,
  });
  meta.closeClient && await meta.closeClient()
  meta.closeClient = client.close;

  const { DOM } = client;
  await DOM.getDocument({
    depth: -1,
    pierce: true,
  });

  DOM.childNodeInserted(async (params) => {
    const { nodeId, backendNodeId, attributes } = params.node;
    if (attributes?.includes("payouts")) {
      const html = (
        await DOM.getOuterHTML({
          nodeId,
          backendNodeId,
        })
      ).outerHTML;
      const $ = cheerio.load(html);
      const multiplierTextRaw = $(".bubble-multiplier.font-weight-bold")
        .text()
        .trim();
      m.lastUpdatedAt = DateTime.now();

      // Sanitize multiplier text: remove non-numeric characters except '.' and ','
      // Replace comma with dot for locales that use comma as decimal separator
      const sanitized = (multiplierTextRaw || '').replace(/[^[0-9].,]/g, '').replace(/,/g, '.');
      let multiplierValue = parseFloat(sanitized);
      if (Number.isNaN(multiplierValue)) {
        // If parsing failed, log and fallback to previous multiplier (if available)
        logger.warn(`Could not parse multiplier text: "${multiplierTextRaw}", sanitized="${sanitized}"`);
        multiplierValue = (typeof m.lastMultiplier === 'number' && m.lastMultiplier) ? m.lastMultiplier : null;
      }
      logger.info(`Received a new datapoint: ${multiplierValue}x`);

      // Track round state - detect new round vs crash
      const roundId = Date.now();
      
      // Check if this is a new round (multiplier resets to 1.00) or crash
      if (m.lastMultiplier !== null && multiplierValue < m.lastMultiplier) {
        // This is a crash - send final result
        logger.info(`Round crashed at: ${m.lastMultiplier}x`);
        
        // Send crash result via socket (if connected)
        sendCrashResult(m.lastMultiplier, m.currentRoundId || roundId);
        
        // Also try HTTP fallback (in case socket not connected) - this is the key data point for prediction
        await sendDataToServer(m.lastMultiplier);
        
        m.currentRoundId = roundId;
        m.isFlying = false;
      } else if (multiplierValue >= 1.00) {
        // This is either new round starting or multiplier increasing
        if (!m.isFlying || m.currentRoundId === null) {
          // New round started
          m.isFlying = true;
          m.currentRoundId = roundId;
          logger.info(`New round started: ${roundId}`);
        }
        // Send live multiplier update while flying (via socket only - not for prediction)
        sendLiveMultiplier(multiplierValue, m.currentRoundId);
      }
      
      m.lastMultiplier = multiplierValue;

      // Save to file (original behavior)
      appendFileSync(
        outputfile,
        `${DateTime.now().toISO()},${multiplierValue}\n`
      );
    }
  });
}

