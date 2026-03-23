export function shouldSkipURL(url) {
  const skipHosts = [
    /^.*doubleclick.net$/,
    /localhost/,
    /^.*googletagmanager.com$/,
  ];

  const skipProtocols = [/^chrome.*:$/];

  const { protocol, hostname } = new URL(url);
  return (
    skipProtocols.some((re) => re.test(protocol)) ||
    skipHosts.some((re) => re.test(hostname))
  );
}

export async function getWSDebugUrl(origin) {
  // Try the local Chrome remote debugging endpoint first. If it's not available
  // (connection refused) automatically launch a headless Chromium via
  // Puppeteer and return its websocket debugger URL so the scraper can connect.
  try {
    const res = await fetch('http://localhost:9222/json');
    const data = await res.json();

    // Prefer targets that are pages (type === 'page') and include the origin
    let found = null;
    for (const target of data) {
      const targetUrl = target.url || '';
      const targetType = target.type || target.description || '';
      // Prefer explicit page targets
      if ((target.type === 'page' || targetType.toLowerCase().includes('page')) && targetUrl.includes(origin.replace('https://', '').replace('http://', ''))) {
        found = target.webSocketDebuggerUrl;
        break;
      }
    }

    // Fallback: accept any target with a websocket url matching origin
    if (!found) {
      for (const target of data) {
        const targetUrl = target.url || '';
        if (target.webSocketDebuggerUrl && targetUrl.includes(origin.replace('https://', '').replace('http://', ''))) {
          found = target.webSocketDebuggerUrl;
          break;
        }
      }
    }

    if (found) return found;
    // Not found on existing debugger, fall through to launch new browser
  } catch (err) {
    // If fetch failed (likely ECONNREFUSED), we'll try launching Chromium.
    // Otherwise, continue to attempt Puppeteer fallback.
  }

  // Fallback: launch a new Chromium instance with Puppeteer and return its wsEndpoint
  try {
    // Dynamic import so this code only requires puppeteer when needed
    const puppeteer = await import('puppeteer');
    const launchOptions = {
      headless: true,
      executablePath: '/usr/bin/google-chrome', // Use system Chrome
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
    };

    // Launch browser and return its websocket debugger url
    const browser = await puppeteer.launch(launchOptions);
    if (typeof browser.wsEndpoint === 'function') {
      return browser.wsEndpoint();
    }

    // If wsEndpoint not available, try accessing the connection's url
    if (browser._connection && browser._connection.url) {
      return browser._connection.url();
    }

    throw new Error('Unable to determine websocket debugger URL from launched browser');
  } catch (puppeteerErr) {
    throw puppeteerErr;
  }
}
