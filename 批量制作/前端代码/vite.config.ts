import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';

/** 始终与 vite.config 同目录，避免在仓库根目录启动时 cwd 过大、监听到番茄/七猫日志等导致狂刷 HMR */
const projectRoot = path.resolve(__dirname);
const localStateDirAbs = path.join(projectRoot, '.local-state');

function ignorePathForViteServer(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, '/');
  if (norm === localStateDirAbs.replace(/\\/g, '/') || norm.endsWith('/.local-state')) {
    return true;
  }
  if (norm.startsWith(localStateDirAbs.replace(/\\/g, '/') + '/')) {
    return true;
  }
  // 任意路径形态下只要出现「/.local-state/」段即忽略（含软链、相对路径）
  if (norm.includes('/.local-state/') || norm.startsWith('.local-state/')) {
    return true;
  }
  return /[/\\]\.local-state([/\\]|$)/.test(filePath);
}

export default defineConfig(({mode}) => {
  // 无前缀：含 DISABLE_HMR、.env 内任意键；与 projectRoot 一致，避免 cwd 不在前时读错 .env
  const env = loadEnv(mode, projectRoot, '');
  const disableHmr = env.DISABLE_HMR === 'true' || process.env.DISABLE_HMR === 'true';

  return {
    root: projectRoot,
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': projectRoot,
      },
    },
    // 首访 dev 时预构建常用依赖，减少白屏等待；遇解析错误请删 node_modules/.vite 后重开
    optimizeDeps: {
      include: ['react', 'react-dom', 'react/jsx-runtime', 'lucide-react', 'motion/react'],
    },
    server: {
      // 端口/ host 以 npm 脚本的 vite 参数为准；若 3000 被占用，终端会换端口，请以 Local: 的地址打开
      // 后端会频繁写 .local-state/*.json，若不忽略会导致 Vite 误触 HMR/整页刷新（闪白）
      watch: {
        ignored: [
          '**/.local-state/**',
          '**/dist/**',
          path.join(localStateDirAbs, '**'),
          '**/.DS_Store',
          '**/.cursor/**',
          '**/*.tsbuildinfo',
          ignorePathForViteServer,
        ],
        // 仍被监听到的文件若「写完再触一次」可合并，减轻连击刷新
        awaitWriteFinish: {
          stabilityThreshold: 50,
          pollInterval: 50,
        },
      },
      // 关闭错误遮罩可减少与全量重载叠加时的刺眼闪动；需看红屏时可设 DISABLE_HMR 或改回 true
      hmr: disableHmr ? false : { overlay: false },
      proxy: {
        '/api': {
          target: env.API_PROXY_TARGET || 'http://127.0.0.1:8787',
          changeOrigin: true,
        },
      },
    },
    preview: {
      proxy: {
        '/api': {
          target: env.API_PROXY_TARGET || 'http://127.0.0.1:8787',
          changeOrigin: true,
        },
      },
    },
  };
});
