/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/*.test.ts'],
  moduleFileExtensions: ['ts', 'js', 'json'],
  clearMocks: true,
  transform: {
    '^.+\\.tsx?$': 'ts-jest',
    // htmlparser2 (used by sanitize-html) ships ESM only. Node loads it natively at runtime,
    // but Jest's CommonJS module loader cannot, so compile just that package to CommonJS.
    '^.+/node_modules/htmlparser2/.+\\.js$': [
      'ts-jest',
      { isolatedModules: true, tsconfig: { allowJs: true, module: 'commonjs', esModuleInterop: true } },
    ],
  },
  // Everything under node_modules is skipped except htmlparser2 and its own nested dependencies.
  transformIgnorePatterns: ['^(?!.*/node_modules/htmlparser2/).*/node_modules/'],
};
