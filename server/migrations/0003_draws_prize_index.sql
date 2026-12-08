-- 獎品「已抽出幾個」按獎品數：沒有這個索引時，每個獎品都要掃整個活動的抽獎紀錄
CREATE INDEX draws_prize ON draws (event_id, prize_id);
