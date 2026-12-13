const fs = require('fs');
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, '../..');
const wsBrowserShim = path.resolve(monorepoRoot, 'node_modules/ws/browser.js');

const config = getDefaultConfig(projectRoot);
config.watchFolders = [monorepoRoot];
config.resolver.unstable_enableSymlinks = true;
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(monorepoRoot, 'node_modules'),
];
config.resolver.extraNodeModules = {
  ...config.resolver.extraNodeModules,
  '@remind/shared': path.resolve(monorepoRoot, 'packages/shared'),
};
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === 'ws' && fs.existsSync(wsBrowserShim)) {
    return {
      filePath: wsBrowserShim,
      type: 'sourceFile',
    };
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
