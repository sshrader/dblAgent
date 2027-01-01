// Bundles the wallet and launch code that /admin uses.
import { build } from 'esbuild';
await build({ entryPoints: ['src/launch/index.js'], outfile: 'dist/launch.js', bundle: true, minify: true, format: 'iife', platform: 'browser', target: 'es2020', globalName: 'PadLaunch', inject: ['src/launch/shim.js'], define: { global: 'globalThis', 'process.env.NODE_ENV': '"production"' }, footer: { js: 'window.PadLaunch=PadLaunch;' }, legalComments: 'none', logLevel: 'warning' });
