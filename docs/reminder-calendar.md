# 提醒月历数据 v1 · 2026-12-18 核对

[日期查询](../reminder-calendar.js)只读取家庭日期 `YYYY-MM-DD`。SaaS 由原有 `dateKey` 按 `Asia/Shanghai` 取日。已有日期直接匹配，公历日序用 ISO 纯日期的 UTC 差计算。月历标注不参与任务排序、投递、积分、兑换或授权。

## 放假与调休

全国节日按《全国年节及纪念日放假办法》区分节日本日与连休。此次核对中国政府网政策文件库，未检得改变以下时间的更正。

| 年度通知 | 文号 | 发布日 | 休 / 班天数 |
| --- | --- | --- | --- |
| [国务院办公厅关于2025年部分节假日安排的通知](https://www.gov.cn/zhengce/content/202411/content_6986382.htm) | 国办发明电〔2024〕12号 | 2024-11-12 | 28 / 5 |
| [国务院办公厅关于2026年部分节假日安排的通知](https://www.gov.cn/zhengce/content/202511/content_7047090.htm) | 国办发明电〔2025〕7号 | 2025-11-04 | 33 / 6 |
| [国务院办公厅关于2027年部分节假日安排的通知](https://www.gov.cn/zhengce/zhengceku/202611/content_7085102.htm) | 国办发明电〔2026〕10号 | 2026-11-05 | 29 / 5 |

新通知或勘误发布时按原文更新 `schedules` 中的日期区间和额外上班日，保留已核实年份。跨年区间按公历年拆分。同步更新此处的版本和来源，并从通知独立抄录[逐日测试](../test/reminder-calendar.test.cjs)。未收录年份保留可确定的节名，提示安排暂缺。

## 农历

用 [lunar-javascript 1.7.9](https://www.npmjs.com/package/lunar-javascript/v/1.7.9)（MIT，© 2018 6tail）离线计算。仅包含历算结果，未分发库代码或年历原文，无运行时依赖。以香港特别行政区政府香港天文台[公历与农历对照表](https://www.hko.gov.hk/tc/gts/time/conversion.htm)交叉核对，原资料权利归原权利人。另见[资料一线通](https://data.gov.hk/en-data/dataset/hk-hko-rss-gregorian-lunar-calendar-conversion-table)及其[使用条款](https://data.gov.hk/en/terms-and-conditions)。

- 对 1900 至 2100 农历年，按 `LunarYear.fromYear(y).getMonthsInYear()` 取得顺序月长、首月 `Solar.fromJulianDay(month.getFirstJulianDay())` 和 `getLeapMonth()` 闰月序号。按 `Solar.fromYmd(y,4,5).getLunar().getJieQiTable()['清明']` 取清明。表按春节与连续月长压缩月首，查询最多减去 13 个月长。1900 年只用于定位 1901 年初。末月自 2100-12-31 起共 29 天，显示截至当天。
- 对照 1901–2100 年 73,049 个日期和 200 个清明日。天文台注 2 提醒远期朔时在午夜附近可能相差一日。唯一月首差异按[2057 年历](https://www.hko.gov.hk/tc/gts/time/calendar/text/files/T2057c.txt)的 9 月 28 日取九月初一，八月 29 天、九月 30 天。后续若有正式历书修订，复核临界月再更新。按[2027 年历](https://www.hko.gov.hk/tc/gts/time/calendar/text/files/T2027c.txt)和当年通知，2 月 5 日除夕、6 日正月初一、7 日初二。
- 日历回归摘要独立取自上方天文台文本年表。按年份顺序读 `T{年份}c.txt` 中以公历日期起头的行，取第二列，`閏` 换 `闰`，`十一月`、`十二月` 换 `冬月`、`腊月`。有清明时在该值后追加 `清明`。逐日追加一个 LF 后按 UTF-8 算 SHA-256。期望摘要不得用被测函数生成。

在仓库根运行 `node --test test/reminder-calendar.test.cjs test/saas-calendar.test.cjs test/saas-package.test.cjs`。设置 `BROWSER_PATH` 为本机 Chrome 或 Edge 路径后运行 `node test/reminder-holidays-browser.cjs` 和 `node test/reminders-calendar-browser.cjs`。截图及尺寸写入 `TEST_ARTIFACT_DIR` 指定目录。
