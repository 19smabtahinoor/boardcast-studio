// macOS: ad-hoc sign the app when no Developer ID certificate is set up,
// so it launches on Apple Silicon (unsigned arm64 apps are refused as "damaged").
const { execFileSync } = require('child_process');
const path = require('path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  if (process.env.CSC_LINK || process.env.CSC_NAME) return; // real signing handles it
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const ent = path.join(__dirname, 'entitlements.mac.plist');
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', '--options', 'runtime',
    '--entitlements', ent, app], { stdio: 'inherit' });
};
