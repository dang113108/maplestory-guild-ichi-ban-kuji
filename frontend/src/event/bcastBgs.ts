/**
 * 特效廣播的背景圖（frontend/public/bcast/01.gif～26.gif，跟網站一起部署）。
 * 每則廣播隨機挑一張；要增減就放檔案進那個資料夾並改這裡的數量。
 */
const COUNT = 26;

export const BCAST_BGS: string[] = Array.from({ length: COUNT }, (_, i) => `${import.meta.env.BASE_URL}bcast/${String(i + 1).padStart(2, '0')}.gif`);