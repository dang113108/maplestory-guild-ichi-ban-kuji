import type { Me } from '../types';

/** 目前登入者（給不方便層層傳 props 的元件用，例如圖片工具判斷能不能上傳） */
let current: Me | null = null;
export const setCurrentMe = (me: Me | null) => {
  current = me;
};
export const currentMe = () => current;
