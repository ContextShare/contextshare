// Run before deploy initialization, which creates the schema and first credential.
const { reportConfiguration } = require('./runtime-check');

reportConfiguration('build');
