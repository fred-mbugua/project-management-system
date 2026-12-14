// ══════════════════════════════════════════════════════════════════════
// Webpack Production Asset Minification & Obfuscation Configuration
// Discovers all readable JS/CSS assets under public/js, public/css,
// public/vendor, and public/sw.js and emits minified + obfuscated
// production bundles into public/obfuscated/ with a fresh build version.
// Original source files and folders are always preserved intact.
// ══════════════════════════════════════════════════════════════════════

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const CssMinimizerPlugin = require('css-minimizer-webpack-plugin');
const WebpackObfuscator = require('webpack-obfuscator');

const PUBLIC_DIR = path.resolve(__dirname, 'public');
const OBFUSCATED_OUT_DIR = path.join(PUBLIC_DIR, 'obfuscated');

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

function discoverEntries() {
  const entries = {};
  const cssStubAssets = [];

  for (const subDir of ['js', 'css', 'vendor']) {
    const rootDir = path.join(PUBLIC_DIR, subDir);
    for (const fullPath of walkFiles(rootDir)) {
      const relPosix = path.relative(PUBLIC_DIR, fullPath).split(path.sep).join('/');
      if (relPosix.endsWith('.js')) {
        const entryName = relPosix.slice(0, -3);
        entries[entryName] = fullPath;
      } else if (relPosix.endsWith('.css')) {
        const entryName = relPosix.slice(0, -4);
        entries[entryName] = fullPath;
        cssStubAssets.push(`${entryName}.js`);
      }
    }
  }

  const swPath = path.join(PUBLIC_DIR, 'sw.js');
  if (fs.existsSync(swPath)) {
    entries['sw'] = swPath;
  }

  return { entries, cssStubAssets };
}

class RemoveEmptyCssJsChunksPlugin {
  constructor(stubAssetNames) {
    this.stubSet = new Set(stubAssetNames);
  }

  apply(compiler) {
    compiler.hooks.thisCompilation.tap('RemoveEmptyCssJsChunksPlugin', (compilation) => {
      const { Compilation } = compiler.webpack;
      compilation.hooks.processAssets.tap(
        {
          name: 'RemoveEmptyCssJsChunksPlugin',
          stage: Compilation.PROCESS_ASSETS_STAGE_SUMMARIZE,
        },
        () => {
          for (const assetName of this.stubSet) {
            if (compilation.getAsset(assetName)) {
              compilation.deleteAsset(assetName);
            }
          }
        }
      );
    });
  }
}

class WriteBuildVersionPlugin {
  apply(compiler) {
    compiler.hooks.afterEmit.tap('WriteBuildVersionPlugin', () => {
      const hash = crypto.createHash('sha256');
      const emittedFiles = walkFiles(OBFUSCATED_OUT_DIR)
        .filter((f) => path.basename(f) !== 'build-version.txt')
        .sort();
      for (const filePath of emittedFiles) {
        const rel = path.relative(OBFUSCATED_OUT_DIR, filePath).split(path.sep).join('/');
        hash.update(rel);
        hash.update(fs.readFileSync(filePath));
      }
      const version = `obf-${hash.digest('hex').slice(0, 12)}`;
      fs.mkdirSync(OBFUSCATED_OUT_DIR, { recursive: true });
      fs.writeFileSync(path.join(OBFUSCATED_OUT_DIR, 'build-version.txt'), version, 'utf8');
    });
  }
}

const { entries, cssStubAssets } = discoverEntries();

module.exports = {
  mode: 'production',
  target: ['web', 'es2018'],
  devtool: false,
  entry: entries,
  output: {
    path: OBFUSCATED_OUT_DIR,
    filename: '[name].js',
    clean: true,
  },
  module: {
    rules: [
      {
        test: /\.css$/i,
        use: [
          MiniCssExtractPlugin.loader,
          {
            loader: 'css-loader',
            options: {
              url: false,
              import: false,
              sourceMap: false,
            },
          },
        ],
      },
    ],
  },
  optimization: {
    minimize: true,
    minimizer: [
      '...',
      new CssMinimizerPlugin({
        minimizerOptions: {
          preset: [
            'default',
            {
              discardComments: { removeAll: true },
            },
          ],
        },
      }),
    ],
  },
  plugins: [
    new MiniCssExtractPlugin({
      filename: '[name].css',
    }),
    new WebpackObfuscator(
      {
        compact: true,
        controlFlowFlattening: true,
        controlFlowFlatteningThreshold: 0.45,
        deadCodeInjection: false,
        debugProtection: false,
        disableConsoleOutput: false,
        identifierNamesGenerator: 'hexadecimal',
        log: false,
        numbersToExpressions: true,
        renameGlobals: false,
        selfDefending: false,
        simplify: true,
        splitStrings: true,
        splitStringsChunkLength: 10,
        stringArray: true,
        stringArrayCallsTransform: true,
        stringArrayCallsTransformThreshold: 0.75,
        stringArrayEncoding: ['base64'],
        stringArrayIndexShift: true,
        stringArrayRotate: true,
        stringArrayShuffle: true,
        stringArrayWrappersCount: 1,
        stringArrayWrappersChainedCalls: true,
        stringArrayThreshold: 0.75,
        transformObjectKeys: false,
        unicodeEscapeSequence: false,
        sourceMap: false,
      },
      cssStubAssets
    ),
    new RemoveEmptyCssJsChunksPlugin(cssStubAssets),
    new WriteBuildVersionPlugin(),
  ],
  performance: {
    hints: false,
  },
  stats: 'minimal',
};
