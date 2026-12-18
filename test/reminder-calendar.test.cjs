'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const calendar = require('../reminder-calendar.js');
const M = require('../model.js');

function* dates(first, last) {
  for (let t = Date.parse(first); t <= Date.parse(last); t += 86400000) yield new Date(t).toISOString().slice(0, 10);
}

test('all 73049 civil dates match the HKO daily text tables, including leap months and Qingming', () => {
  const hash = createHash('sha256');
  let length = 11, leapMonths = 0;
  for (const date of dates('1901-01-01', '2100-12-31')) {
    const { lunar, festival, detail } = calendar(date);
    assert.ok(lunar && detail.startsWith('农历'), date);
    if (lunar.endsWith('月')) {
      assert.ok(length === 29 || length === 30, date);
      if (lunar.startsWith('闰')) leapMonths++;
      assert.ok(detail.startsWith('农历' + lunar + '初一'), date);
      length = 1;
    } else if (date !== '1901-01-01') length++;
    hash.update(lunar + (festival === '清明' ? '清明' : '') + '\n');
  }
  assert.equal(leapMonths, 73);
  assert.equal(hash.digest('hex'), '71f3cc995951659ce998842446ebb9b61787bd405bcadbe8614123069af804c0');
});

test('every day of each State Council notice has the expected single rest or work designation', () => {
  const notices = {
    2025: ['元旦 0101', '春节 0128 0129 0130 0131 0201 0202 0203 0204 -0126 -0208', '清明节 0404 0405 0406',
      '劳动节 0501 0502 0503 0504 0505 -0427', '端午节 0531 0601 0602', '国庆节、中秋节 1001 1002 1003 1004 1005 1006 1007 1008 -0928 -1011'],
    2026: ['元旦 0101 0102 0103 -0104', '春节 0215 0216 0217 0218 0219 0220 0221 0222 0223 -0214 -0228', '清明节 0404 0405 0406',
      '劳动节 0501 0502 0503 0504 0505 -0509', '端午节 0619 0620 0621', '中秋节 0925 0926 0927', '国庆节 1001 1002 1003 1004 1005 1006 1007 -0920 -1010'],
    2027: ['元旦 0101 0102 0103', '春节 0205 0206 0207 0208 0209 0210 0211 0212 0213 -0131 -0214', '清明节 0403 0404 0405',
      '劳动节 0501 0502 0503 0504 0505 -0508', '端午节 0609', '中秋节 0915', '国庆节 1001 1002 1003 1004 1005 1006 1007 -0926 -1009']
  };
  const expected = new Map();
  for (const [year, groups] of Object.entries(notices)) {
    for (const group of groups) {
      const [name, ...entries] = group.split(' ');
      for (const entry of entries) {
        const date = year + '-' + entry.slice(-4, -2) + '-' + entry.slice(-2);
        assert.ok(!expected.has(date));
        expected.set(date, { name, badge: entry.startsWith('-') ? '班' : '休' });
      }
    }
  }
  for (const date of dates('2025-01-01', '2027-12-31')) {
    const info = calendar(date), target = expected.get(date);
    assert.ok(info.hasSchedule);
    assert.equal(info.badge, target?.badge || '', date);
    if (target) {
      assert.ok(info.detail.includes(target.name), date);
      assert.ok(info.detail.endsWith(target.badge === '班' ? '调休上班' : '放假'), date);
      expected.delete(date);
    }
  }
  assert.equal(expected.size, 0);
});

test('festivals, adjacent civil dates, missing schedules and range limits', () => {
  for (const [date, text] of Object.entries({
    '1900-12-31': '', '1901-01-01': '农历冬月十一 · 元旦', '2100-12-31': '农历腊月初一', '2101-01-01': '元旦',
    '2024-02-29': '农历正月二十', '2025-06-25': '农历六月初一', '2025-07-25': '农历闰六月初一',
    '2026-02-14': '农历腊月廿七 · 春节调休上班', '2026-02-17': '农历正月初一 · 春节 · 放假',
    '2026-02-18': '农历正月初二 · 春节假期 · 放假', '2026-03-03': '农历正月十五',
    '2026-12-31': '农历冬月廿三', '2027-02-06': '农历正月初一 · 春节 · 放假',
    '2027-02-07': '农历正月初二 · 春节假期 · 放假', '2057-09-28': '农历九月初一'
  })) assert.equal(calendar(date).detail, text, date);
  assert.match(calendar('2027-01-01').detail, /^农历冬月廿四/);
  assert.match(calendar('2027-02-05').detail, /^农历腊月廿九 · 除夕/);
  assert.match(calendar('2020-10-01').detail, /国庆节、中秋节/);
  assert.equal(calendar('2020-10-01').badge, '');
  assert.equal(calendar('2020-10-01').hasSchedule, false);
  assert.equal(calendar('2009-06-27').festival, '', 'leap fifth month does not repeat Dragon Boat Festival');
  for (const [date, name] of Object.entries({ '01-01':'元旦', '02-16':'除夕', '02-17':'春节', '04-05':'清明', '05-01':'劳动', '06-19':'端午', '09-25':'中秋', '10-01':'国庆' })) {
    assert.equal(calendar('2026-' + date).festival, name);
  }
  assert.equal(calendar('2025-10-01').festival, '国庆');
  assert.equal(calendar('2025-10-06').festival, '中秋');
  assert.equal(calendar(M.dateKey('2026-02-16T15:59:59Z', 'Asia/Shanghai')).festival, '除夕');
  assert.equal(calendar(M.dateKey('2026-02-16T16:00:00Z', 'Asia/Shanghai')).festival, '春节');
});
