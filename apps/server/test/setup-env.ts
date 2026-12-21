// Runs in every test worker before the test files load, so the module-level loadConfig() in each
// file sees the test database and never the development one.
import { testUrl } from './db-url.js';

process.env.DATABASE_URL = testUrl();
