/** 背景預先下載分割檔：下載期間載入失敗不自動重整（見 main.tsx） */
let prefetching = 0;
export const isPrefetching = () => prefetching > 0;

export function hasWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

/** 籤箱（three.js，約 1 MB）：趁空檔先下載，點進活動時就不用再等 */
export function prefetchStage() {
  // 不支援 WebGL 的裝置用平面籤箱，不需要
  if (!hasWebGL()) return;
  prefetching++;
  import('../event/stage/KujiStage')
    .catch(() => {})
    .finally(() => prefetching--);
}
