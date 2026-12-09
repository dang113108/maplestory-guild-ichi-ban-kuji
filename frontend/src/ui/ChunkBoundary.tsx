import { Component, type ReactNode } from 'react';

/**
 * 分割檔（籤箱、後台）載入失敗時，不要整頁空白：留一個重新整理的按鈕。
 * 通常是部署了新版、舊頁面要的檔案已經不在（main.tsx 會先自動重整一次，這裡接住剩下的情況）。
 */
export class ChunkBoundary extends Component<{ children: ReactNode; className?: string }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className={`chunk-failed ${this.props.className || ''}`}>
        <p>這部分載入失敗了（網站可能剛更新）</p>
        <button className="btn" onClick={() => location.reload()}>
          重新整理
        </button>
      </div>
    );
  }
}
