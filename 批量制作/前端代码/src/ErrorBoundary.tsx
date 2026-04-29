import React from 'react';

type Props = { children: React.ReactNode };

type State = { hasError: boolean; error: Error | null };

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  render() {
    if (this.state.hasError && this.state.error) {
      const e = this.state.error;
      return (
        <div
          style={{
            minHeight: '100vh',
            padding: 24,
            fontFamily: 'ui-sans-serif, system-ui, sans-serif',
            background: 'rgb(241, 245, 249)',
            color: 'rgb(15, 23, 42)',
          }}
        >
          <h1 style={{ fontSize: 18, fontWeight: 700, marginBottom: 12 }}>页面加载出错</h1>
          <p style={{ fontSize: 13, lineHeight: 1.6, marginBottom: 8, color: 'rgb(71, 85, 105)' }}>
            请打开浏览器开发者工具 (F12) 查看「控制台」和「网络」是否红色报错；若
            <code>localhost:3000</code>
            被其他程序占用，终端里 Vite 可能已改到
            <code>3001</code>。请以终端里打印的
            <code>Local: http://…</code> 为准。
          </p>
          <pre
            style={{
              fontSize: 12,
              padding: 12,
              background: 'white',
              border: '1px solid rgb(226, 232, 240)',
              borderRadius: 8,
              overflow: 'auto',
              color: 'rgb(185, 28, 28)',
            }}
          >
            {e.message}
            {e.stack ? `\n\n${e.stack}` : ''}
          </pre>
        </div>
      );
    }
    // React 19 类型在部分 tsconfig 下对 class 的 props 推断偏严，需显式按 Component 取 props
    return (this as React.Component<Props, State>).props.children;
  }
}
