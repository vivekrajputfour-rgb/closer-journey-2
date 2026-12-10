#!/usr/bin/env node
// Netlify build step: writes site/config.js from environment variables and bundles the default rubric for demo mode.
const fs = require('fs'), path = require('path');
const root = path.resolve(__dirname, '..');
const url = process.env.SUPABASE_URL || '', key = process.env.SUPABASE_ANON_KEY || '';
fs.writeFileSync(path.join(root, 'site', 'config.js'),
  `window.__CONFIG__ = ${JSON.stringify({ supabaseUrl: url, supabaseAnonKey: key })};\n`);
const rubric = JSON.parse(fs.readFileSync(path.join(root, 'worker', 'rubric.default.json'), 'utf8'));
fs.writeFileSync(path.join(root, 'site', 'js', 'rubric-default.js'), `window.__RUBRIC_DEFAULT__ = ${JSON.stringify(rubric)};\n`);
const starter = JSON.parse(fs.readFileSync(path.join(root, 'supabase', 'starter_training.json'), 'utf8'));
fs.writeFileSync(path.join(root, 'site', 'js', 'starter-training.js'), `window.__STARTER__ = ${JSON.stringify(starter)};\n`);
console.log(url ? `config.js written for ${url}` : 'No SUPABASE_URL set: site will start in DEMO mode');
