import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {ErrorBoundary} from './ErrorBoundary.tsx';
import './index.css';

const el = document.getElementById('root');
if (!el) {
  throw new Error('未找到 #root 节点，请检查 index.html');
}

// 不使用 StrictMode：与 motion/react 的 AnimatePresence、无限循环动画在 React 19 下同源卸载时
// 易触发 “removeChild: 要删除的节点不是此节点的子节点”。开发若需双调用检查，可临时包一层 <StrictMode>。
createRoot(el).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
