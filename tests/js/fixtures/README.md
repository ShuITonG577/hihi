# 节气验收数据

`solar-terms-hko.json` 每年按小寒至冬至列出 24 个公历日期，共 36 年、864 个日期。数据来自香港天文台的公历与农历日期对照表。提取时逐年读取英文文本，保留「Solar terms」栏非空行的月、日，并按公历日期排序。香港和北京时间使用同一 UTC+8 日期。

- [香港天文台公历与农历日期对照表](https://www.hko.gov.hk/en/gts/time/conversion.htm)
- [2026 年原表](https://www.hko.gov.hk/en/gts/time/calendar/text/files/T2026e.txt)

日期数据仅用于测试。应用计算使用 [lunar.js](../../../assets/lunar.js) 中的太阳视黄经算法。
