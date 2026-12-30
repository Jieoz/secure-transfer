'use strict';
// Exact unmodified official npm dist bytes. Updating needs an explicit version/pin review.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..');
const pins={
 'vendor/libsodium-0.9.0.js':'066d41c6b2390c12f9f200f466d12fa30d1e9edd740774a97831018feab956bd',
 'vendor/libsodium-wrappers-0.9.0.js':'06f4e56b5734edf909670420ae11a4f4a8ed475a82f0817e92bd740f1fdbd752',
 'vendor/libsodium-NOTICES':'ce7b8ba14db085aadb72359226ccf7273225db31dad653242a7726a10dabbbd4'
};
for(const [file,expected] of Object.entries(pins)){
 const actual=crypto.createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex');
 if(actual!==expected)throw Error(`Vendor pin mismatch: ${file}`);
}
const lock=JSON.parse(fs.readFileSync(path.join(root,'package-lock.json')));
for(const name of ['libsodium','libsodium-wrappers'])if(lock.packages[`node_modules/${name}`].version!=='0.9.0')throw Error('Unexpected sodium runtime version');
console.log('PASS official sodium 0.9.0 dist/ISC notice SHA-256 pins and runtime lock');
