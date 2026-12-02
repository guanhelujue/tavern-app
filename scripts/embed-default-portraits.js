/* global __dirname */

const fs = require('fs');
const path = require('path');

const base = path.join(__dirname, '..', 'assets', 'portraits');
const out = path.join(__dirname, '..', 'src', 'constants', 'default-portraits.ts');
const male = fs.readFileSync(path.join(base, 'default-male.jpg')).toString('base64');
const female = fs.readFileSync(path.join(base, 'default-female.jpg')).toString('base64');

const content = [
  '/** Bundled default portraits for character-card PHOTO slots (gender fallback). */',
  `export const DEFAULT_MALE_PORTRAIT_DATA_URI = 'data:image/jpeg;base64,${male}';`,
  `export const DEFAULT_FEMALE_PORTRAIT_DATA_URI = 'data:image/jpeg;base64,${female}';`,
  '',
].join('\n');

fs.writeFileSync(out, content);
console.log('wrote', out, 'bytes', content.length);
