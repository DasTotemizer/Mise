import { build } from 'esbuild';
await build({
  entryPoints: ['src/main.ts', 'src/cli.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outdir: 'dist',
  sourcemap: true,
  packages: 'external',
  // The shared workspace package is TypeScript source, so bundle it in.
  external: [],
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
