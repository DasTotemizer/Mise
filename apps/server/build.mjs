import { build } from 'esbuild';
await build({
  entryPoints: ['src/main.ts', 'src/cli.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outdir: 'dist',
  sourcemap: true,
  // Bundle our own code and the TypeScript-source workspace package; leave npm packages external.
  plugins: [
    {
      name: 'bundle-shared',
      setup(b) {
        b.onResolve({ filter: /.*/ }, (args) => {
          if (args.path === '@mise/shared' || args.path.startsWith('.') || args.path.startsWith('/')) return null;
          return { path: args.path, external: true };
        });
      },
    },
  ],
  banner: { js: "import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);" },
});
console.log('server built');
