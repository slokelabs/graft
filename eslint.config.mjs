import antfu from '@antfu/eslint-config'

export default antfu(
  {
    typescript: true,
    react: true,
    ignores: [
      '**/dist/**',
      '**/data/**',
      'develop/**',
      'flake.nix',
      'flake.lock',
    ],
  },
  {
    rules: {
      'node/prefer-global/process': 'off',
      'node/prefer-global/buffer': 'off',
      'ts/consistent-type-definitions': 'off',
    },
  },
  {
    files: [
      'apps/web/**/*',
    ],
    rules: {
      'react-refresh/only-export-components': 'off',
    },
  },
  {
    files: [
      'packages/cli/**/*',
      'apps/server/**/*',
      'scripts/**/*',
      '**/*.test.ts',
      '**/*.spec.ts',
    ],
    rules: {
      'no-console': 'off',
    },
  },
)
