// The performance benchmark: `npm run bench`. Same environment as the component
// suite, but it only picks up __bench__/*.bench.tsx, so `npm test` never runs it.
const base = require('./jest.config');

module.exports = {
  ...base,
  testMatch: ['<rootDir>/__bench__/**/*.bench.tsx'],
  testPathIgnorePatterns: ['/node_modules/'],
};
