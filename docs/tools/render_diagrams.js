const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core'); // resolved from the project's node_modules
const CHROME_PATH = process.env.CHROME_PATH || '/usr/bin/google-chrome';

// Renders every diagrams/*.svg to a 2.5x PNG (used by the DOCX build; the PDF embeds the SVG).
const DIAGRAMS_DIR = path.join(__dirname, 'diagrams');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
  });

  const svgs = fs.readdirSync(DIAGRAMS_DIR).filter((f) => f.endsWith('.svg')).sort();
  for (const file of svgs) {
    const svgPath = path.join(DIAGRAMS_DIR, file);
    const pngPath = svgPath.replace(/\.svg$/, '.png');
    const svgContent = fs.readFileSync(svgPath, 'utf8');
    const wMatch = svgContent.match(/width="(\d+)"/);
    const hMatch = svgContent.match(/height="(\d+)"/);
    const width = wMatch ? parseInt(wMatch[1], 10) : 920;
    const height = hMatch ? parseInt(hMatch[1], 10) : 340;

    const page = await browser.newPage();
    await page.setViewport({ width, height, deviceScaleFactor: 2.5 });
    await page.setContent(`<!DOCTYPE html><html><head><style>*{margin:0;padding:0;box-sizing:border-box;}body{background:#fff;width:${width}px;height:${height}px;overflow:hidden;}</style></head><body>${svgContent}</body></html>`);
    await page.screenshot({ path: pngPath, type: 'png' });
    await page.close();
    console.log('Rendered:', path.basename(pngPath), `${width}x${height} @2.5x`);
  }

  await browser.close();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
