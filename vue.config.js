const webpack = require('webpack');
const { buildCsp } = require('./csp.config');
const { buildInfo } = require('./build-info');

const BUILD = buildInfo();
process.env.VUE_APP_BUILD_INFO = JSON.stringify(BUILD);

// Emits version.json next to index.html (fetched uncached to detect updates).
class VersionFilePlugin {
  apply(compiler) {
    compiler.hooks.thisCompilation.tap('VersionFile', (compilation) => {
      compilation.hooks.processAssets.tap({ name: 'VersionFile', stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL }, () => {
        compilation.emitAsset('version.json', new webpack.sources.RawSource(JSON.stringify(BUILD)));
      });
    });
  }
}
const FAST = process.env.FAST === '1' && process.env.NODE_ENV !== 'production';

module.exports = {
  publicPath: './',
  outputDir: 'dist',
  productionSourceMap: false,
  lintOnSave: true,
  chainWebpack: (config) => {
    config.plugin('html').tap((args) => {
      args[0].csp = buildCsp(process.env);
      return args;
    });
  },
  configureWebpack: {
    resolve: {
      fallback: {
        http: false,
        https: false,
        stream: false,
        url: false,
        querystring: false,
        zlib: false,
        path: false,
        fs: false,
        crypto: false,
        os: false,
        net: false,
        tls: false,
        dns: false,
        child_process: false,
      },
    },
    optimization: {
      minimize: !FAST,
    },
    plugins: [
      // webpack 5 dropped the Node.js polyfills; isomorphic-git and
      // @isomorphic-git/lightning-fs still rely on the Buffer global.
      new webpack.ProvidePlugin({
        Buffer: ['buffer', 'Buffer'],
      }),
      new VersionFilePlugin(),
    ],
  },
};
