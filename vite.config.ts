import cloudflare from '@cloudflare/oxlint-config/vite-plus';
import { defineConfig } from 'vite-plus';

export default defineConfig({
  staged: {
    '*': 'vp check --fix',
  },
  lint: {
    extends: [cloudflare],
    env: cloudflare.env,
    ignorePatterns: [
      ...cloudflare.ignorePatterns,
      'skills/*/assets/**/*.test.ts',
    ],
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  fmt: {
    ignorePatterns: ['pnpm-lock.yaml', 'prompts/**'],
    printWidth: 80,
    semi: true,
    singleQuote: true,
    trailingComma: 'all',
    sortPackageJson: true,
  },
  test: {
    globalSetup: 'tests/support/types-setup.ts',
    setupFiles: 'tests/support/own-git.ts',
    testTimeout: 30_000,
  },
  pack: {
    entry: ['extensions/cli.ts'],
    platform: 'node',
    dts: false,
    deps: { alwaysBundle: [/.*/], onlyBundle: false },
  },
});
