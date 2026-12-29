/* A lightweight points home. Dates and balances follow the shared domain model. */
(function (root, factory) {
  'use strict';
  var chartSeq = 0;
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./model.js'));
  else root.FamilyHomePoints = factory(root.FamilyModel);
}(typeof window !== 'undefined' ? window : this, function (M) {
  'use strict';
  var chartSeq = 0;

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function shortDate(key) { return Number(key.slice(5, 7)) + '.' + Number(key.slice(8, 10)); }
  function dateLabel(key) { return Number(key.slice(5, 7)) + '月' + Number(key.slice(8, 10)) + '日'; }
  function draw(options, name) { return options.icon ? options.icon(name) : ''; }
  function button(options, action, content, className, id, label) {
    if (options.button) return options.button(action, content, className, id, label);
    return '<button type="button" class="' + esc(className) + '" data-action="' + esc(action) + '"' + (id == null ? '' : ' data-id="' + esc(id) + '"') + (label ? ' aria-label="' + esc(label) + '"' : '') + '>' + content + '</button>';
  }
  function kindLabel(kind) { return { points: '加分', redemption: '礼品兑换', purchase: '道具购买' }[kind]; }

  function reminderDynamics(options) {
    var state = options && options.state, zone = options && options.zone;
    var rows = (state && state.tasks || []).filter(function (task) {
      return M.isActiveTask(task) && task.done && task.completionStatus === 'completed_early' && task.completedAt;
    }).sort(function (a, b) {
      return new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime() || a.id.localeCompare(b.id);
    });
    if (!rows.length) return '';
    var items = rows.map(function (task) {
      var completed = M.calendarParts(task.completedAt, zone);
      return '<li class="reminder-dynamic-row"><span class="reminder-dynamic-icon" aria-hidden="true">' + draw(options, 'calendar') + '</span>' +
        '<span class="reminder-dynamic-copy"><strong>' + esc(task.title) + '</strong><span>原定 ' + esc(dateLabel(task.date)) + ' · 完成于 ' + esc(dateLabel(completed.date) + ' ' + completed.time) + '</span></span>' +
        '<span class="reminder-dynamic-status">提前完成</span></li>';
    }).join('');
    return '<section class="points-reminder-dynamics points-paper" aria-labelledby="points-reminder-dynamics-heading"><div class="points-section-heading"><h2 id="points-reminder-dynamics-heading">提醒动态</h2><span class="reminder-dynamic-caption">未来事项</span></div><ul class="reminder-dynamic-list">' + items + '</ul></section>';
  }

  function ledgerRecords(state) {
    var rows = [], actionIndexes = Object.create(null);
    state.appliedActions.forEach(function (id, index) { actionIndexes[id] = index; });
    [['points', state.points, 'points-'], ['redemption', state.redemptions, 'redeem-'], ['purchase', state.petPurchases || [], 'purchase-']].forEach(function (source, sourceOrder) {
      source[1].forEach(function (record, index) {
        var actionId = record.id.indexOf(source[2]) === 0 ? record.id.slice(source[2].length) : '';
        var actionIndex = actionIndexes[actionId];
        rows.push({ id: record.id, kind: source[0], itemId: record.itemId, categoryId: record.categoryId || '', name: record.name, reason: record.reason || record.note || '',
          points: record.points, at: record.at, photoCount: source[0] === 'points' && Array.isArray(record.photoIds) ? record.photoIds.length : 0,
          timestamp: new Date(record.at).getTime(), order: index, sourceOrder: sourceOrder,
          actionIndex: actionIndex === undefined ? -1 : actionIndex,
          positive: source[0] === 'points', kindLabel: record.gameId ? '游戏兑换' : kindLabel(source[0]) });
      });
    });
    // Only equal recorded times use saved action order. Unmatched legacy rows follow
    // matched rows, then keep category priority and newest append within each ledger.
    // Category priority is a display fallback, not an inferred cross-ledger chronology.
    rows.sort(function (a, b) { return b.timestamp - a.timestamp || b.actionIndex - a.actionIndex || a.sourceOrder - b.sourceOrder || b.order - a.order; });
    return rows;
  }
  function behaviorKey(record) { return record.itemId ? 'item:' + record.itemId : 'custom:' + record.name; }

  function groupBehaviors(records, pointItems) {
    var byKey = Object.create(null), names = Object.create(null), items = Object.create(null), groups = [];
    pointItems.forEach(function (item) { items[item.id] = item; });
    records.forEach(function (record) {
      // Separate templates stay separate even when their saved names match.
      var key = behaviorKey(record), at = record.timestamp, group = byKey[key];
      if (!group) {
        group = { key: key, itemId: record.itemId || '', name: record.name, count: 0, points: 0, days: [], latest: -Infinity,
          reason: '', categoryName: record.categoryName, variedNames: false };
        byKey[key] = group; groups.push(group);
      }
      group.count += 1; group.points += record.points;
      if (record.name !== group.name) group.variedNames = true;
      if (record.categoryName !== group.categoryName) group.categoryName = '';
      if (group.days.indexOf(record.day) === -1) group.days.push(record.day);
      if (at > group.latest) { group.latest = at; group.name = record.name; group.reason = record.reason || ''; }
    });
    groups.sort(function (a, b) { return b.count - a.count || b.points - a.points || b.latest - a.latest || a.key.localeCompare(b.key); });
    groups.forEach(function (group) { names[group.name] = (names[group.name] || 0) + 1; });
    var duplicateContexts = new Map();
    groups.forEach(function (group) {
      var item = items[group.itemId];
      group.source = group.itemId ? '常用行为' : '自定义加分';
      group.description = group.itemId && item ? item.reason : group.reason;
      group.sameName = names[group.name] > 1;
      if (group.sameName && group.itemId) {
        group.description = (group.categoryName ? group.categoryName + ' · ' : '') +
          (item ? '默认 +' + item.points + ' 分' : '原常用项') + (group.description ? ' · ' + group.description : '');
        var context = JSON.stringify([group.name, group.description]);
        if (!duplicateContexts.has(context)) duplicateContexts.set(context, []);
        duplicateContexts.get(context).push(group);
      } else if (item && !group.description) group.description = '默认 +' + item.points + ' 分';
    });
    duplicateContexts.forEach(function (same) {
      if (same.length < 2) return;
      same.sort(function (a, b) { return a.key.localeCompare(b.key); }).forEach(function (group, index) {
        group.description += ' · 同名项 ' + (index + 1) + '/' + same.length;
      });
    });
    return groups;
  }

  function isDateKey(value, zone) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    try { return M.dateKey(value, zone) === value; } catch (e) { return false; }
  }
  function spanDays(from, to) {
    var fp = from.split('-'), tp = to.split('-');
    return Math.round((Date.UTC(+tp[0], +tp[1] - 1, +tp[2]) - Date.UTC(+fp[0], +fp[1] - 1, +fp[2])) / 86400000) + 1;
  }
  function formatRangeLabel(from, to) {
    if (from.slice(0, 4) === to.slice(0, 4)) return shortDate(from) + ' — ' + shortDate(to);
    return Number(from.slice(0, 4)) + '.' + shortDate(from) + ' — ' + Number(to.slice(0, 4)) + '.' + shortDate(to);
  }
  function resolvePeriod(options, today, zone) {
    options = options || {};
    var period = options.period || '7', from, to = today, label, previousLabel;
    if (period === 'custom' && options.from >= '2000-01-01' && isDateKey(options.from, zone) && isDateKey(options.to, zone) && options.from <= options.to && options.to <= today) {
      from = options.from; to = options.to; label = '这段时间'; previousLabel = '上个同周期';
    } else if (period === '30') {
      from = M.addDays(today, -29, zone); label = '近 30 天'; previousLabel = '上个 30 天';
    } else if (period === 'month') {
      from = today.slice(0, 8) + '01'; label = '本月'; previousLabel = '上个同周期';
    } else {
      period = '7'; from = M.addDays(today, -6, zone); label = '近 7 天'; previousLabel = '上个 7 天';
    }
    return { period: period, from: from, to: to, days: spanDays(from, to),
      label: label, previousLabel: previousLabel, rangeLabel: formatRangeLabel(from, to) };
  }
  function makeDay(key, today, zone) {
    var parts = M.calendarParts(key, zone);
    return { key: key, label: key === today ? '今天' : '周' + ['日', '一', '二', '三', '四', '五', '六'][parts.weekday],
      dateLabel: dateLabel(key), shortDate: shortDate(key), points: 0, count: 0, records: [] };
  }

  function average(points, count) { return count ? Math.round(points / count * 10) / 10 : null; }
  function share(part, total) { return total ? part / total * 100 : 0; }
  function shareText(percent) { return percent > 0 && percent < 1 ? '<1%' : Math.round(percent) + '%'; }
  function compareCategories(metric) {
    return function (a, b) {
      return b[metric] - a[metric] || b.points - a.points || b.count - a.count || a.order - b.order;
    };
  }
  function categoryMetrics(row, earned, count) {
    row.avgPoints = average(row.points, row.count);
    row.pointsShare = share(row.points, earned);
    row.countShare = share(row.count, count);
    row.pointsDelta = row.points - row.previousPoints;
    row.countDelta = row.count - row.previousCount;
    return row;
  }
  function analyze(options) {
    options = options || {};
    var state = options.state, zone = options.zone, now = options.now === undefined ? new Date() : options.now;
    var today = M.dateKey(options.today === undefined ? now : options.today, zone), totals = M.totals(state), ledger = ledgerRecords(state);
    var yesterdayKey = M.addDays(today, -1, zone);
    var periodInfo = resolvePeriod(options, today, zone);
    var days = [], byDay = Object.create(null), sparseDays = Object.create(null), records = [];
    var earned = 0, count = 0, activeDays = 0, todayEarned = 0, todayCount = 0;
    var denseDays = periodInfo.days <= 31;
    if (denseDays) {
      for (var i = 0; i < periodInfo.days; i += 1) {
        var key = M.addDays(periodInfo.from, i, zone);
        byDay[key] = days.length;
        days.push(makeDay(key, today, zone));
      }
    }
    var report = M.categoryAnalysisRange(state, periodInfo.from, periodInfo.to, zone || null);
    var categories = new Map(report.rows.map(function (row) { return [row.categoryId, row]; }));
    var previous = { earned: 0, count: 0, activeDays: 0, records: [] }, previousDates = new Set();
    var startAt = new Date(M.calendarTimestamp(report.previousFrom, '00:00', zone)).getTime();
    var endAt = new Date(M.calendarTimestamp(M.addDays(periodInfo.to, 1, zone), '00:00', zone)).getTime();
    var todayStart = new Date(M.calendarTimestamp(today, '00:00', zone)).getTime();
    var todayEnd = new Date(M.calendarTimestamp(M.addDays(today, 1, zone), '00:00', zone)).getTime();
    // Daily detail and behavior metadata inherit the same newest-first ledger order.
    ledger.forEach(function (record) {
      if (record.kind !== 'points') return;
      var timestamp = record.timestamp;
      if (timestamp >= todayStart && timestamp < todayEnd) {
        todayEarned += record.points; todayCount += 1;
      }
      if (timestamp < startAt || timestamp >= endAt) return;
      record.day = M.dateKey(record.at, zone);
      var category = categories.get(record.categoryId) || categories.get('');
      record.categoryId = category ? category.categoryId : '';
      record.categoryName = category ? category.name : '未分类';
      if (record.day < report.from) {
        previous.earned += record.points; previous.count += 1;
        previousDates.add(record.day); previous.records.push(record);
        return;
      }
      var day;
      if (denseDays) {
        day = days[byDay[record.day]];
      } else {
        day = sparseDays[record.day];
        if (!day) { day = makeDay(record.day, today, zone); sparseDays[record.day] = day; }
      }
      day.points += record.points; day.count += 1; earned += record.points; count += 1; records.push(record);
      day.records.push(record);
    });
    if (!denseDays) {
      Object.keys(sparseDays).sort().forEach(function (dayKey) {
        byDay[dayKey] = days.length;
        days.push(sparseDays[dayKey]);
      });
    }
    categories.forEach(function (row) { row.dailyPoints = new Array(days.length).fill(0); });
    records.forEach(function (record) {
      var category = categories.get(record.categoryId) || categories.get('');
      var index = byDay[record.day];
      if (category && index !== undefined) category.dailyPoints[index] += record.points;
    });
    days.forEach(function (day) {
      if (day.count) activeDays += 1;
    });
    previous.activeDays = previousDates.size;

    var metric = options.metric === 'count' ? 'count' : 'points';
    var zeroCategories = [], catalog = M.pointCategories(state);
    catalog.forEach(function (cat, index) {
      var row = categories.get(cat.id);
      if (row) {
        row.order = index;
        row.archived = cat.archived;
      } else if (!cat.archived) {
        zeroCategories.push(categoryMetrics({ categoryId: cat.id, name: cat.name, order: index,
          points: 0, count: 0, activeDays: 0, previousPoints: 0, previousCount: 0 }, earned, count));
      }
    });
    var uncatRow = categories.get('');
    if (uncatRow) uncatRow.order = catalog.length;
    report.rows.forEach(function (row) {
      row.activeDays = row.dailyPoints.filter(function (points) { return points > 0; }).length;
      categoryMetrics(row, earned, count);
    });
    var scored = report.rows.filter(function (row) { return row.categoryId && row.count; }).sort(compareCategories(metric));
    var chartBars = scored.length > 6 ? scored.slice(0, 5) : scored.slice();
    var rest = scored.length > 6 ? scored.slice(5) : [];
    if (rest.length) {
      var restPoints = awardedPoints(rest);
      var restCount = rest.reduce(function (sum, row) { return sum + row.count; }, 0);
      chartBars.push({ categoryId: '__other__', name: '其他 ' + rest.length + ' 类', other: true, restCount: rest.length,
        points: restPoints, count: restCount, pointsShare: share(restPoints, earned), countShare: share(restCount, count) });
    }
    if (uncatRow && uncatRow.count) { uncatRow.uncat = true; chartBars.push(uncatRow); }

    return { today: today, zone: zone, period: periodInfo.period, periodLabel: periodInfo.label,
      previousLabel: periodInfo.previousLabel, periodDays: periodInfo.days,
      from: periodInfo.from, to: periodInfo.to, rangeLabel: periodInfo.rangeLabel,
      totals: totals, earned: earned, count: count, activeDays: activeDays, todayEarned: todayEarned, todayCount: todayCount,
      avgPoints: average(earned, count), pointsDelta: earned - previous.earned, countDelta: count - previous.count,
      metric: metric, zeroCategories: zeroCategories, categoryReport: report, previous: previous, chartBars: chartBars, otherCategories: rest,
      days: days, behaviors: groupBehaviors(records, state.pointItems), recent: ledger.slice(0, 3).map(function (row) {
        var parts = M.calendarParts(row.at, zone);
        row.day = parts.date;
        row.dayLabel = parts.date === today ? '今天' : parts.date === yesterdayKey ? '昨天' : dateLabel(parts.date);
        row.clock = parts.time;
        row.timeLabel = row.dayLabel + ' ' + row.clock;
        return row;
      }) };
  }
  function summaryFor(options) { return options.summary || analyze(options); }
  function amountClass(value) { return String(value).length > 7 ? ' points-amount-long' : ''; }

  function pendingBanner(options, state) {
    var pointReqs = (state && state.pointRequests || []).filter(function (row) { return row.status === 'pending'; });
    var giftReqs = (state && state.requests || []).filter(function (row) { return row.status === 'pending'; });
    var total = pointReqs.length + giftReqs.length;
    if (!total) return '';
    var latestPoint = pointReqs.length ? pointReqs[pointReqs.length - 1] : null;
    var latestGift = giftReqs.length ? giftReqs[giftReqs.length - 1] : null;
    var preview = latestPoint
      ? latestPoint.name + ' +' + latestPoint.points + ' 分'
      : latestGift.name + ' −' + latestGift.points + ' 分';
    var badge = latestPoint && Array.isArray(latestPoint.photoIds) && latestPoint.photoIds.length
      ? photoBadge(options, latestPoint.photoIds.length)
      : '';
    var title = total === 1 ? '待审批申请' : total + ' 份孩子申请待审批';
    return button(options, 'home-inbox',
      '<span class="points-pending-copy"><span class="points-pending-head"><span class="points-pending-dot" aria-hidden="true"></span><strong>' + title + '</strong></span><span class="points-pending-detail"><small>' + esc(preview) + '</small>' + badge + '</span></span>' +
      '<span class="points-pending-cta">去审批' + draw(options, 'chevron') + '</span>',
      'points-pending-banner', '', title + '，' + preview + '，打开审批中心');
  }
  function wallet(options, summary) {
    var total = summary.totals;
    var balances = '<span class="points-balance-row"><span>历史总积分</span><strong class="points-total" data-testid="earned-points">' + total.earned + '</strong></span>' +
      '<span class="points-balance-row points-available"><span>可兑换积分</span><strong data-testid="available-points">' + total.available + '</strong></span>';
    var label = '历史总积分' + total.earned + '，可兑换积分' + total.available + '，查看积分记录';
    var today = '<div class="points-today"><div class="points-today-head"><span class="points-today-label">今日获得</span>' +
      '<span class="points-today-count">' + summary.todayCount + ' 次加分</span></div>' +
      '<strong class="points-today-score' + amountClass(summary.todayEarned) + '"><span class="points-score-sign">+</span>' + summary.todayEarned + '<small>分</small></strong></div>';
    return '<section class="points-wallet points-paper" aria-label="积分操作"><div class="points-wallet-values">' + today +
      button(options, 'records', balances, 'points-balance-entry', '', label) + '</div><div class="points-main-actions">' +
      button(options, 'add-points', draw(options, 'plus') + '<span>加分</span>', 'btn primary points-add', '', '加分') +
      button(options, 'jump-rewards', draw(options, 'gift') + '<span>兑换礼品</span>', 'btn points-redeem', '', '礼品兑换') + '</div>' +
      pendingBanner(options, options.state) + '</section>';
  }
  function axisNumber(n) {
    if (n >= 1e12) return n / 1e12 + '万亿';
    if (n >= 1e8) return n / 1e8 + '亿';
    if (n >= 1e4) return n / 1e4 + '万';
    return String(n);
  }
  function chartCeiling(maximum) {
    var magnitude = Math.pow(10, Math.floor(Math.log10(maximum)));
    var step = [1, 2, 3, 4, 5, 6, 8, 10].find(function (n) { return n * magnitude >= maximum; });
    return 2 * Math.ceil(step * magnitude / 2);
  }
  var trendMarkers = [
    '<circle r="2.7"/>',
    '<path d="M0 -3.6 L3.6 0 0 3.6 -3.6 0Z"/>',
    '<rect x="-2.7" y="-2.7" width="5.4" height="5.4"/>'
  ];
  function lineChart(summary, rows) {
    var days = summary.days;
    var maximum = Math.max.apply(null, rows.map(function (row) { return Math.max.apply(null, row.dailyPoints); }));
    if (!maximum) return '';
    var ceiling = chartCeiling(maximum), intervals = days.length - 1;
    var lines = rows.map(function (row, series) {
      var values = row.dailyPoints.map(function (n) { return Number(((1 - n / ceiling) * 100).toFixed(3)); });
      var markers = values.map(function (y, index) {
        if (!row.dailyPoints[index]) return '';
        var x = intervals ? index / intervals * 100 : 50;
        return '<svg x="' + x + '%" y="' + y + '%" width="1" height="1" overflow="visible">' + trendMarkers[series] + '</svg>';
      }).join('');
      if (!intervals) return '<g class="trend-series-' + series + '">' + markers + '</g>';
      var points = values.map(function (y, index) { return index + ',' + y; }).join(' ');
      var areaPoints = '0,100 ' + points + ' ' + intervals + ',100';
      var gradId = 'trend-area-grad-' + (++chartSeq);
      var area = series === 0 ? '<defs><linearGradient id="' + gradId + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#2e578b" stop-opacity=".13"/><stop offset="100%" stop-color="#2e578b" stop-opacity="0"/></linearGradient></defs><polygon class="trend-area" points="' + areaPoints + '" fill="url(#' + gradId + ')"/>' : '';
      return '<g class="trend-series-' + series + '"><svg width="100%" height="100%" viewBox="0 0 ' + intervals + ' 100" preserveAspectRatio="none" overflow="visible">' +
        area + '<polyline vector-effect="non-scaling-stroke" points="' + points + '"/></svg>' + markers + '</g>';
    }).join('');
    var readings = rows.map(function (row) {
      return row.name + '。' + row.dailyPoints.map(function (n, i) { return days[i].dateLabel + ' ' + n + ' 分'; }).join('，');
    }).join('。');
    var dates = days.map(function (day) {
      var label = day.key === summary.today ? '今天' : day.shortDate;
      return '<span><time datetime="' + esc(day.key) + '">' + esc(label) + '</time></span>';
    }).join('');
    return '<figure class="points-trend-chart"><div class="trend-y" aria-hidden="true"><span>' + axisNumber(ceiling) + '分</span><span>' + axisNumber(ceiling / 2) + '</span><span>0</span></div>' +
      '<svg class="trend-plot" role="img" aria-label="' + esc('每日分类获分。' + readings) + '">' +
      '<g class="trend-grid"><line x2="100%"/><line y1="50%" y2="50%" x2="100%"/><line y1="100%" y2="100%" x2="100%"/></g>' + lines +
      '</svg><div class="trend-x" aria-hidden="true">' + dates + '</div></figure>';
  }
  function periodDeltaText(current, previous, unit) {
    var diff = current - previous;
    if (diff === 0) return '持平';
    return (diff > 0 ? '+' : '−') + Math.abs(diff) + (unit ? ' ' + unit : '');
  }
  function periodDeltaClass(current, previous) {
    return current > previous ? 'is-up' : current < previous ? 'is-down' : 'is-flat';
  }
  function changeLabel(row) {
    return periodDeltaText(row.points, row.previousPoints, '分');
  }
  function trendEntry(options, row, series) {
    var key = '<svg class="trend-key trend-series-' + series + '" viewBox="0 0 24 12" aria-hidden="true"><line x1="1" y1="6" x2="23" y2="6"/><g transform="translate(12 6)">' + trendMarkers[series] + '</g></svg>';
    var label = row.name + '，近 7 天 ' + row.points + ' 分，上个 7 天 ' + row.previousPoints + ' 分，查看每日加分明细';
    var content = '<span class="trend-category">' + key + '<span>' + esc(row.name) + '</span></span><strong>' + row.points + ' 分</strong><span class="trend-change">' + changeLabel(row) + '</span>' + draw(options, 'chevron');
    return '<li>' + button(options, 'home-category', content, 'trend-entry', row.categoryId, label) + '</li>';
  }
  function weekStats(summary, compact) {
    var periodLabel = summary.periodLabel || '近 7 天', previousLabel = summary.previousLabel || '上个 7 天';
    var fields = [
      ['获得积分', summary.earned, summary.previous.earned, '分'],
      ['加分次数', summary.count, summary.previous.count, '次'],
      ['加分天数', summary.activeDays, summary.previous.activeDays, '天']
    ];
    var previousAverage = average(summary.previous.earned, summary.previous.count);
    var rangeHint = summary.categoryReport ? formatRangeLabel(summary.categoryReport.previousFrom, summary.categoryReport.previousTo) : '';
    var caption = rangeHint ? '<p class="trend-compare-caption">对比' + esc(previousLabel) + '（' + esc(rangeHint) + '）</p>' : '';
    return caption + '<div class="' + (compact ? 'trend-week-stats' : 'points-summary-stats') + '" role="group" aria-label="' + esc(periodLabel + '和' + previousLabel + '的加分记录') + '">' +
      fields.map(function (field) {
        var valueClass = String(field[1]).length > 8 ? ' class="points-small-amount"' : '';
        return '<div><span>' + field[0] + (field[3] === '天' ? ' · 共 ' + summary.periodDays + ' 天' : '') + '</span><strong' + valueClass + '>' + field[1] + '<small> ' + field[3] +
          '</small></strong><small class="stat-prev"><span>' + esc(previousLabel) + ' ' + field[2] + ' ' + field[3] + '</span><em class="stat-delta ' + periodDeltaClass(field[1], field[2]) + '">' +
          periodDeltaText(field[1], field[2], field[3]) + '</em></small></div>';
      }).join('') + '<div><span>次均加分</span><strong' + (String(summary.avgPoints).length > 8 ? ' class="points-small-amount"' : '') + '>' + (summary.avgPoints == null ? '—' : summary.avgPoints + '<small> 分/次</small>') +
      '</strong><small class="stat-prev">上期 ' + (previousAverage == null ? '—' : previousAverage + ' 分/次') + '</small></div></div>';
  }
  function behaviorContext(group) {
    return group.source + (group.variedNames ? ' · 含不同记录名称' : '') + (group.description ? ' · ' + group.description : '');
  }
  function repeatedBehavior(options, groups) {
    // For equally many distinct days, keep the existing count-first ranking.
    var group = groups.reduce(function (best, row) {
      return row.count > 1 && (!best || row.days.length > best.days.length) ? row : best;
    }, null);
    if (!group) return '';
    var context = group.sameName ? behaviorContext(group) : '';
    var frequency = group.days.length + ' 天里记了 ' + group.count + ' 次';
    var title = group.variedNames ? '多次使用的常用项 · 最近一笔' : '多次记录的行为';
    var content = '<span class="trend-highlight-copy"><small>' + title + '</small><strong>' + esc(group.name) + '</strong>' +
      (context ? '<span>' + esc(context) + '</span>' : '') + '</span><span class="trend-highlight-count">' + frequency + '</span>' + draw(options, 'chevron');
    return button(options, 'home-behavior', content, 'trend-highlight', group.key, title + '，' + group.name + '，' +
      (context ? context + '，' : '') + frequency + '，查看这些加分记录');
  }
  function ratioSegments(summary, rows, shown) {
    var segments = shown.map(function (row, idx) {
      return { name: categoryLabel(row), points: row.points, series: idx };
    }).filter(function (item) { return item.points > 0; });
    var shownSum = segments.reduce(function (acc, item) { return acc + item.points; }, 0);
    if (rows.length > shown.length && summary.earned > shownSum) {
      segments.push({ name: '其他', points: summary.earned - shownSum, series: 3 });
    }
    return segments;
  }
  function categoryRatioStrip(summary, rows, shown) {
    var segments = ratioSegments(summary, rows, shown);
    if (!segments.length || !summary.earned) return '';
    var bar = segments.map(function (seg) {
      return '<i class="ratio-seg donut-series-' + seg.series + '" style="flex:' + seg.points + ' 1 0%"></i>';
    }).join('');
    var items = segments.map(function (seg) {
      return '<li class="trend-ratio-item"><i class="trend-share-dot donut-series-' + seg.series + '" aria-hidden="true"></i><span>' + esc(seg.name) + '</span><b>' + seg.points + '</b></li>';
    }).join('');
    return '<div class="trend-ratio"><div class="trend-ratio-bar" aria-hidden="true">' + bar + '</div>' +
      '<ul class="trend-ratio-list" aria-label="近7天分类占比">' + items + '</ul></div>';
  }
  function categoryMix(summary, rows, shown) {
    var segments = ratioSegments(summary, rows, shown);
    if (!segments.length || !summary.earned) return '';
    var circ = 238.761, offset = 0;
    var arcs = segments.map(function (seg) {
      var len = Number((seg.points / summary.earned * circ).toFixed(2));
      var arc = '<circle class="donut-seg donut-series-' + seg.series + '" cx="50" cy="50" r="38" stroke-dasharray="' + len + ' ' + circ + '" stroke-dashoffset="' + (-offset).toFixed(2) + '"/>';
      offset += len;
      return arc;
    }).join('');
    var bars = segments.map(function (seg) {
      var width = Math.max(8, Math.round(seg.points / summary.earned * 100));
      return '<li class="trend-share-item"><div class="trend-share-top"><span class="trend-share-name"><i class="trend-share-dot donut-series-' + seg.series + '" aria-hidden="true"></i><span>' + esc(seg.name) + '</span></span><b>' + seg.points + '<small> 分</small></b></div><span class="trend-bar-track" aria-hidden="true"><i class="trend-bar-fill donut-series-' + seg.series + '" style="width:' + width + '%"></i></span></li>';
    }).join('');
    var label = summary.periodLabel || '近 7 天';
    return '<div class="trend-mix"><div class="trend-donut" aria-hidden="true"><svg viewBox="0 0 100 100"><circle class="donut-track" cx="50" cy="50" r="38"/>' + arcs +
      '</svg><span class="trend-donut-center"><strong>+' + compactBarPoints(summary.earned) + '</strong><small>' + esc(summary.period === '7' ? '近7天' : label) + '</small></span></div><ul class="trend-share-list" aria-label="' + esc(label) + '分类占比">' + bars + '</ul></div>';
  }
  function compactBarPoints(n) {
    if (n >= 1e12) return Number((n / 1e12).toFixed(1)) + '万亿';
    if (n >= 1e8) return Number((n / 1e8).toFixed(1)) + '亿';
    if (n >= 1e4) return Number((n / 1e4).toFixed(1)) + '万';
    return String(n);
  }
  function categoryLabel(row) { return row.name + (row.archived ? '（已归档）' : ''); }
  function categorySwitch(options, action, label, selected, choices) {
    return '<div class="cat-metric-seg" role="radiogroup" aria-label="' + label + '">' + choices.map(function (choice) {
      return button(options, action, choice[1], 'cat-metric-btn', choice[0])
        .replace('<button ', '<button role="radio" aria-checked="' + (selected === choice[0]) + '" ');
    }).join('') + '</div>';
  }
  var metrics = [['points', '按积分'], ['count', '按次数']];
  function breakBarName(name) {
    var chars = Array.from(name), mid = Math.ceil(chars.length / 2);
    if (chars.length <= 2) return esc(name);
    return esc(chars.slice(0, mid).join('')) + '<wbr>' + esc(chars.slice(mid).join(''));
  }
  function categoryTrend(options) {
    var summary = summaryFor(options), bars = summary.chartBars || [], period = summary.period || '7';
    var heading = '<header class="trend-heading"><h2>分类加分</h2>' +
      button(options, 'home-week', '分类报表' + draw(options, 'chevron'), 'trend-more', '', '查看' + summary.periodLabel + '分类加分报表') + '</header>';
    var periodDefs = [['7', '近7天'], ['30', '近30天'], ['month', '本月'], ['custom', '自定义']];
    var seg = '<div class="cat-period-seg" role="radiogroup" aria-label="统计时间">' + periodDefs.map(function (item) {
      var active = period === item[0];
      var extra = item[0] === 'custom' ? ' aria-haspopup="dialog"' : '';
      return button(options, 'home-period', item[1], 'cat-period-btn' + (active ? ' is-active' : ''), item[0], item[1])
        .replace('<button ', '<button role="radio" aria-checked="' + active + '"' + extra + ' ');
    }).join('') + '</div>';
    var editGlyph = draw(options, 'edit') || '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14 5 5 5M3 21l5-1L21 7a3.5 3.5 0 0 0-5-5L3 15z"/></svg>';
    var rangeControl = period === 'custom'
      ? button(options, 'home-range-edit', '<span>' + esc(summary.rangeLabel) + '</span>' + editGlyph, 'cat-range-btn', '', '修改时间，当前 ' + summary.rangeLabel)
      : '<span class="cat-range-text">' + esc(summary.rangeLabel) + '</span>';
    var brief = '<div class="cat-summary-bar"><strong class="cat-total' + (String(summary.earned).length > 7 ? ' cat-total-long' : '') + '">+' + summary.earned + '<small>分 · ' + summary.count + ' 次</small></strong><div class="cat-range-slot">' + rangeControl + '</div></div>';
    var metric = summary.metric, byCount = metric === 'count', unit = byCount ? '次' : '分';
    var switcher = categorySwitch(options, 'home-cat-metric', '统计维度', metric, metrics);
    var plot, kpis = '';
    if (bars.length) {
      var current = byCount ? summary.count : summary.earned, prior = byCount ? summary.previous.count : summary.previous.earned;
      var delta = prior ? '较上期 ' + periodDeltaText(current, prior, unit) : '上期 0 ' + unit;
      kpis = '<div class="cat-kpi-strip"><span>活跃 ' + summary.activeDays + '/' + summary.periodDays + ' 天</span><span>次均 ' + summary.avgPoints +
        ' 分</span><span class="cat-delta-pill stat-delta ' + periodDeltaClass(current, prior) + '">' + delta + '</span></div>';
      var max = Math.max.apply(null, bars.map(function (bar) { return bar[metric]; }));
      var columns = bars.map(function (bar) {
        var height = Math.max(8, Math.round(bar[metric] / max * 112));
        var shownVal = byCount ? String(bar.count) : compactBarPoints(bar.points);
        var secondary = byCount ? compactBarPoints(bar.points) + '分' : bar.count + '次';
        var percent = shareText(bar[metric + 'Share']);
        var cls = 'cat-bar-col' + (bar.other ? ' is-other' : '') + (bar.uncat ? ' is-uncat' : '') + (shownVal.length >= 3 ? ' is-compact' : '');
        var actionName = bar.other ? 'home-other-categories' : 'home-category';
        var label = bar.name + '，' + bar.points + ' 分，' + bar.count + ' 次，' + (byCount ? '次数' : '积分') + '占比 ' + percent +
          (bar.archived ? '，已归档' : '') + (bar.other ? '，展开查看' : '，查看明细');
        var name = categoryLabel(bar), nameHtml = bar.other ? '其他<br>' + bar.restCount + ' 类' : breakBarName(name);
        var content = '<span class="cat-bar-stage"><span class="cat-bar-val"><b>' + shownVal + '</b><small>' + unit + '</small></span>' +
          '<span class="cat-bar-fill" aria-hidden="true" style="height:' + height + 'px"></span></span>' +
          '<span class="cat-bar-meta"><span class="cat-bar-name">' + nameHtml + '</span><small class="cat-bar-count">' + secondary +
          '</small><small class="cat-bar-share">' + esc(percent) + '</small></span>';
        var minWidth = Math.max(48, Math.ceil(name.length / 2) * 12 + 6, (shownVal.length + 1) * 11, secondary.length * 11);
        return button(options, actionName, content, cls, bar.other ? '' : bar.categoryId, label)
          .replace('<button ', '<button style="--bar-min:' + minWidth + 'px" ');
      }).join('');
      plot = '<div class="cat-bar-plot"><div class="cat-bar-chart" data-bar-count="' + bars.length + '" role="group" aria-label="' +
        (byCount ? '各分类加分次数' : '各分类加分') + '，从多到少">' + columns + '</div></div>';
    } else {
      var prev = summary.previous, emptyTitle = period === '7' ? '这 7 天还没有加分记录' : (summary.periodLabel || '这段时间') + '还没有加分记录';
      var emptyHint = prev && prev.count
        ? (summary.previousLabel || '上个 7 天') + '共记了 ' + prev.earned + ' 分，分布在 ' + prev.activeDays + ' 天，共 ' + prev.count + ' 次。'
        : '记下一笔加分，就能看到各分类的对比。';
      plot = '<div class="cat-bar-plot"><div class="cat-bar-empty"><strong>' + esc(emptyTitle) + '</strong><p>' + esc(emptyHint) + '</p></div></div>';
    }
    return '<section class="points-trend" aria-label="分类加分">' + heading + seg + '<div class="cat-overview">' + brief + switcher + '</div>' + kpis + plot + '</section>';
  }
  function otherCategoriesBody(options) {
    var summary = summaryFor(options), rows = summary.otherCategories || [];
    var sub = '<p class="other-cat-sub">' + esc(summary.periodLabel || '近 7 天') + ' · ' + esc(summary.rangeLabel) + '</p>';
    if (!rows.length) return '<div class="other-cat-wrap">' + sub + '<p class="points-summary-empty">没有其他分类加分</p></div>';
    var metric = summary.metric;
    var items = rows.map(function (row) {
      var width = row[metric + 'Share'];
      var content = '<span class="other-cat-name">' + esc(categoryLabel(row)) + '</span>' +
        '<span class="other-cat-track" aria-hidden="true"><i style="width:' + width + '%"></i></span>' +
        '<span class="other-cat-val"><b>' + row.points + '</b><small> 分 · ' + row.count + ' 次</small><small>' + (metric === 'count' ? '次数' : '积分') + '占比 ' + esc(shareText(width)) + '</small></span>' +
        draw(options, 'chevron');
      return '<li>' + button(options, 'home-category', content, 'other-cat-row', row.categoryId,
        categoryLabel(row) + '，' + row.points + ' 分，' + row.count + ' 次，占比 ' + shareText(width) + '，查看明细') + '</li>';
    }).join('');
    return '<div class="other-cat-wrap">' + sub + '<ul class="other-cat-list">' + items + '</ul></div>';
  }
  function photoBadge(options, count) {
    if (!count) return '';
    var glyph = draw(options, 'photo') || '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="8.5" cy="10" r="1.5"/><path d="m21 15-4.5-4.5a1.5 1.5 0 0 0-2.1 0L7 18"/></svg>';
    return '<span class="points-record-photo-badge" role="img" aria-label="' + count + ' 张照片" title="' + count + ' 张照片">' + glyph + (count > 1 ? '<span>' + count + '</span>' : '') + '</span>';
  }
  function recentEntry(options, row) {
    var detail = row.positive ? row.reason : row.kindLabel + (row.reason ? ' · ' + row.reason : '');
    var amountClass = row.positive ? 'is-earned' : 'is-spent';
    if (String(row.points).length > 6) amountClass += ' points-small-amount';
    var content = '<time class="points-record-time" datetime="' + esc(row.at) + '" aria-label="' + esc(row.timeLabel) + '">' + esc(row.clock) + '</time>' +
      '<span class="points-record-copy"><strong>' + esc(row.name) + '</strong>' + photoBadge(options, row.photoCount) + (detail ? '<span class="points-record-reason">' + esc(detail) + '</span>' : '') + '</span>' +
      '<b class="points-record-amount ' + amountClass + '">' + (row.positive ? '+' : '−') + row.points + '<small> 分</small></b>' + draw(options, 'chevron');
    var label = row.name + '，' + row.timeLabel + '，' + (row.positive ? '加' : '使用') + row.points + '分，查看详情';
    return '<li class="points-recent-row">' + button(options, 'record-detail', content, 'points-record-link points-record-open', row.kind + ':' + row.id, label) + '</li>';
  }
  function recent(options, summary) {
    var days = [];
    summary.recent.forEach(function (row) {
      var day = days[days.length - 1];
      if (!day || day.key !== row.day) {
        day = { key: row.day, label: row.dayLabel, entries: [] };
        days.push(day);
      }
      day.entries.push(recentEntry(options, row));
    });
    var groups = days.map(function (day) {
      var headingId = 'points-record-day-' + esc(day.key);
      return '<div class="points-record-day' + (day.key === summary.today ? ' is-today' : '') + '"><h3 id="' + headingId + '"><time datetime="' + esc(day.key) + '">' + esc(day.label) + '</time></h3>' +
        '<ul class="points-recent-list" role="list" aria-labelledby="' + headingId + '">' + day.entries.join('') + '</ul></div>';
    });
    return '<section class="points-recent points-paper" aria-labelledby="points-recent-heading"><div class="points-section-heading"><h2 id="points-recent-heading">' + (options && options.childHeading ? esc(options.childHeading) : '最近记录') + '</h2>' +
      button(options, 'records', '全部' + draw(options, 'chevron'), 'text-button points-section-link', '', '查看全部积分记录') + '</div>' +
      (days.length ? '<div class="points-record-days">' + groups.join('') + '</div>' : '<div class="points-records-empty"><p>暂无积分记录</p></div>') + '</section>';
  }
  function templateCategoryLabels(state) {
    var labels = Object.create(null), groups = new Map(), categories;
    (state ? state.pointItems : []).forEach(function (item) {
      if (!item.enabled) return;
      var key = JSON.stringify([item.name, item.points]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    });
    groups.forEach(function (items) {
      if (items.length < 2) return;
      var ids = items.map(function (item) {
        return item.categoryId === undefined ? M.suggestPointCategory(state, { itemId: item.id, name: item.name, reason: item.reason }) : item.categoryId;
      });
      if (ids.every(function (id) { return id === ids[0]; })) return;
      if (!categories) categories = new Map(M.pointCategories(state).map(function (c) { return [c.id, c.name + (c.archived ? '（已归档）' : '')]; }));
      items.forEach(function (item, index) { labels[item.id] = categories.get(ids[index]) || '未分类'; });
    });
    return labels;
  }
  function starMascotSvg() {
    return '<svg class="island-mascot" viewBox="0 0 120 120" fill="none" aria-hidden="true">' +
      '<circle cx="60" cy="60" r="52" fill="#FFF2D6"/>' +
      '<path d="M60 15L72.6 41.2L101.4 45.2L80.4 65.4L85.5 94L60 80.3L34.5 94L39.6 65.4L18.6 45.2L47.4 41.2L60 15Z" fill="#FFBD3D" stroke="#F59E0B" stroke-width="4" stroke-linejoin="round"/>' +
      '<circle cx="49" cy="56" r="3.6" fill="#5C3300"/>' +
      '<circle cx="71" cy="56" r="3.6" fill="#5C3300"/>' +
      '<circle cx="42" cy="63" r="4.5" fill="#FF8FA3" opacity="0.65"/>' +
      '<circle cx="78" cy="63" r="4.5" fill="#FF8FA3" opacity="0.65"/>' +
      '<path d="M53 65C55.5 69 64.5 69 67 65" stroke="#5C3300" stroke-width="3.2" stroke-linecap="round"/>' +
      '</svg>';
  }
  function wishlistGoal(options, state, available) {
    var enabled = (state && state.rewards || []).filter(function (r) { return r.enabled; });
    if (!enabled.length) return '';
    var preferredId = state && state.settings && state.settings.preferredReward;
    var target = preferredId ? enabled.filter(function (r) { return r.id === preferredId; })[0] : null;
    if (!target) {
      var sorted = enabled.slice().sort(function (a, b) { return a.points - b.points; });
      target = sorted.filter(function (r) { return r.points > available; })[0] || sorted[sorted.length - 1];
    }
    var gap = Math.max(0, target.points - available);
    var pct = target.points > 0 ? Math.max(available > 0 ? 8 : 0, Math.min(100, Math.round(available / target.points * 100))) : 100;
    var hint = gap > 0 ? '再拿 ' + gap + ' 颗星就能换「' + target.name + '」啦' : '星星够啦！可以去申请「' + target.name + '」';
    return button(options, 'redeem',
      '<div class="child-goal-top"><span class="child-goal-tag">' + draw(options, 'spark') + '心愿目标 · ' + esc(target.name) + '</span><span class="child-goal-cost">' + available + ' / ' + target.points + '</span></div>' +
      '<div class="child-goal-track" aria-hidden="true"><span class="child-goal-fill" style="width:' + pct + '%"></span></div>' +
      '<p class="child-goal-hint">' + esc(hint) + ' ›</p>',
      'child-goal-card' + (gap === 0 ? ' is-ready' : ''), target.id, hint);
  }
  function childRequestsSection(options, summary) {
    var state = options.state, zone = summary.zone;
    var items = [], creditedById = Object.create(null);
    (state && state.points || []).forEach(function (row) { if (row && row.id) creditedById[row.id] = row; });
    (state && state.pointRequests || []).forEach(function (row) {
      if (row.status === 'cancelled') return;
      var updatedDay = M.dateKey(row.updatedAt, zone);
      if (row.status !== 'pending' && updatedDay < summary.from) return;
      var credited = row.status === 'approved' && row.pointId ? creditedById[row.pointId] : null;
      items.push({ kind: 'point', id: row.id, name: credited ? credited.name : row.name, points: credited ? credited.points : row.points, status: row.status,
        reviewNote: row.reviewNote || '', photoCount: Array.isArray(row.photoIds) ? row.photoIds.length : 0,
        at: new Date(row.updatedAt).getTime() });
    });
    (state && state.requests || []).forEach(function (row) {
      if (row.status === 'cancelled') return;
      var updatedDay = M.dateKey(row.updatedAt, zone);
      if (row.status !== 'pending' && updatedDay < summary.from) return;
      items.push({ kind: 'gift', id: row.id, name: row.name, points: row.points, quantity: row.quantity || 1,
        status: row.status, reviewNote: '', photoCount: 0, at: new Date(row.updatedAt).getTime() });
    });
    items.sort(function (a, b) {
      var ap = a.status === 'pending' ? 0 : 1, bp = b.status === 'pending' ? 0 : 1;
      return ap - bp || b.at - a.at;
    });
    var visible = items.slice(0, 5);
    var pendingCount = items.filter(function (row) { return row.status === 'pending'; }).length;
    var statusText = { pending: '等家长审批', approved: '已通过', rejected: '未通过' };
    var rows = visible.map(function (item) {
      var sign = item.kind === 'point' ? '+' : '−';
      var title = item.name + (item.kind === 'gift' && item.quantity > 1 ? ' × ' + item.quantity : '');
      var pill = '<span class="island-req-badge is-' + esc(item.status) + '">' + esc(statusText[item.status] || '') + ' ' + sign + item.points + ' 分</span>';
      var bubble = item.reviewNote ? '<div class="island-praise-bubble">家长回复：' + esc(item.reviewNote) + '</div>' : '';
      var meta = '<div class="island-req-meta">' + (item.photoCount ? photoBadge(options, item.photoCount) + '<span>已附照片</span>' : '<span>文字申请</span>') + '</div>';
      var body = '<div class="island-req-top"><span class="island-req-name">' + esc(title) + '</span>' + pill + '</div>' + bubble + meta;
      var main = item.kind === 'point'
        ? button(options, 'point-request-detail', body, 'island-req-main', item.id, title + '，' + (statusText[item.status] || ''))
        : '<div class="island-req-main">' + body + '</div>';
      var cancelAction = item.status === 'pending'
        ? button(options, item.kind === 'point' ? 'point-request-cancel' : 'redemption-cancel', '撤回', 'island-cancel-btn', item.id, '撤回' + title)
        : '';
      return '<li class="island-req-item is-' + esc(item.status) + '">' + main + cancelAction + '</li>';
    }).join('');
    var heading = '<div class="points-section-heading"><h2 id="child-requests-heading">我的小成绩单' +
      (pendingCount ? '<span class="child-req-count">' + pendingCount + '</span>' : '') + '</h2>' +
      button(options, 'records', '历史记录' + draw(options, 'chevron'), 'text-button points-section-link', '', '查看积分和兑换记录') + '</div>';
    return '<section class="island-requests-card points-paper" data-testid="child-requests" aria-labelledby="child-requests-heading">' + heading +
      (rows ? '<ul class="island-req-list">' + rows + '</ul>' : '<p class="child-requests-empty">完成一件好事后，点上方「我做好事啦」告诉爸妈吧</p>') + '</section>';
  }
  function childBackButton(options) {
    return button(options, 'child-tab', '<span aria-hidden="true">←</span><span>回小岛</span>', 'island-back-btn', 'home', '回小岛');
  }

  function childEarnPage(options) {
    var state = options.state || {}, items = (state.pointItems || []).filter(function (p) { return p.enabled; });
    var banner = '<section class="island-page-banner"><div><h2>我做好事啦 · 选一项加分</h2><p>挑一个好习惯交任务，或拍照记下你的新进步</p></div>' +
      '<div class="island-banner-actions">' + childBackButton(options) + '<span class="island-tile-icon" aria-hidden="true">' + draw(options, 'spark') + '</span></div></section>';
    var tiles = items.map(function (p) {
      return '<article class="island-tile"><div><div class="island-tile-top"><span class="island-tile-icon">' + draw(options, 'star') +
        '</span><span class="island-tile-pts">+' + p.points + ' 颗星</span></div><h3>' + esc(p.name) + '</h3>' +
        (p.reason ? '<small>' + esc(p.reason) + '</small>' : '<small>点下方按钮快速申报</small>') + '</div>' +
        button(options, 'child-earn-preset', '点我交任务', 'island-tile-btn', p.id, '申请加分：' + p.name) + '</article>';
    }).join('');
    var customTile = '<article class="island-tile is-custom"><div><div class="island-tile-top"><span class="island-tile-icon is-blue">' + draw(options, 'camera') +
      '</span><span class="island-tile-pts">自由申报</span></div><h3>其他好事拍照</h3><small>自己填写做了什么，还可以拍照片哦</small></div>' +
      button(options, 'child-point-request', '马上记录', 'island-tile-btn is-primary', '', '自定义申请加分') + '</article>';
    return '<section class="points-home child-home island-earn-page" data-home-mode="points" aria-label="赚星星"><h1 class="points-home-title">赚星星</h1>' +
      banner + '<div class="island-tile-grid">' + tiles + customTile + '</div></section>';
  }
  function childShopPage(options, summary) {
    var state = options.state || {}, total = summary.totals, now = options.now || new Date(), zone = summary.zone;
    var enabled = (state.rewards || []).filter(function (r) { return r.enabled; });
    var pendingReq = (state.requests || []).filter(function (r) { return r.status === 'pending'; })[0] || null;
    var banner = '<section class="island-page-banner"><div><h2>心愿小铺 · 可用 ' + total.available + ' 颗星</h2><p>攒够星星就能申请心仪礼物，请爸爸妈妈帮忙兑现</p></div>' +
      '<div class="island-banner-actions">' + button(options, 'rewards-history', '兑换记录' + draw(options, 'chevron'), 'text-button points-section-link', '', '查看兑换记录') + childBackButton(options) + '</div></section>';
    var pendingHtml = pendingReq
      ? '<div class="island-pending-gift"><div><strong>申请兑换：' + esc(pendingReq.name) + (pendingReq.quantity > 1 ? ' × ' + pendingReq.quantity : '') +
        '</strong><small style="display:block;color:#8c5c26;margin-top:2px">−' + pendingReq.points + ' 颗星 · 等爸妈确认</small></div>' +
        button(options, 'redemption-cancel', '撤回', 'island-cancel-btn', pendingReq.id, '撤回礼物申请') + '</div>'
      : '';
    var withPerm = enabled.map(function (r, idx) {
      var perm = M.availability(state, r.id, now, zone, 1);
      return { reward: r, perm: perm, order: idx };
    });
    withPerm.sort(function (a, b) {
      if (a.perm.allowed !== b.perm.allowed) return a.perm.allowed ? -1 : 1;
      return a.reward.points - b.reward.points || a.order - b.order;
    });
    var cards = withPerm.map(function (entry) {
      var r = entry.reward, perm = entry.perm, pct = r.points > 0 ? Math.min(100, Math.round(total.available / r.points * 100)) : 100;
      var gap = Math.max(0, r.points - total.available);
      var hint = perm.allowed ? '星星够啦，可以申请兑换' : gap > 0 ? '还差 ' + gap + ' 颗星' : (perm.reason || '暂不可兑换');
      return '<article class="island-tile' + (perm.allowed ? ' is-affordable' : '') + '"><div><div class="island-tile-top"><span class="island-tile-icon is-blue">' +
        draw(options, r.icon || 'gift') + '</span><span class="island-tile-pts">' + r.points + ' 颗星</span></div><h3>' + esc(r.name) + '</h3>' +
        '<small>' + esc(hint) + '</small>' +
        (!perm.allowed && r.points > 0 ? '<div class="island-mini-track" aria-hidden="true"><span style="width:' + pct + '%"></span></div>' : '') +
        '</div>' +
        button(options, 'redeem', perm.allowed ? '申请兑换' : '看看心愿', 'island-tile-btn ' + (perm.allowed ? 'is-primary' : 'is-muted'), r.id, '查看礼物' + r.name) + '</article>';
    }).join('');
    var emptyShop = '<section class="island-requests-card"><p class="child-requests-empty">爸爸妈妈还没有上架礼物哦，先多攒些星星吧</p></section>';
    return '<section class="points-home child-home island-shop-page" data-home-mode="points" aria-label="心愿小铺"><h1 class="points-home-title">心愿小铺</h1>' +
      banner + (options.gameCard || '') + pendingHtml + (cards ? '<div class="island-tile-grid">' + cards + '</div>' : emptyShop) + '</section>';
  }
  function render(options) {
    var summary = summaryFor(options);
    return '<section class="points-home" data-home-mode="points" aria-label="积分首页"><h1 class="points-home-title">成长积分册</h1>' +
      wallet(options, summary) + reminderDynamics(options) + categoryTrend(Object.assign({}, options, { summary: summary })) + recent(options, summary) + '</section>';
  }
  function renderChild(options) {
    var summary = summaryFor(options), total = summary.totals, childTab = options.childTab || 'home';
    if (childTab === 'earn') return childEarnPage(options, summary);
    if (childTab === 'shop') return childShopPage(options, summary);
    var balanceBtn = '<button type="button" class="island-balance-btn" data-action="records" aria-label="我的星星罐，可用' + total.available + '颗星，今日获得' + summary.todayEarned + '，累计' + total.earned + '，查看记录">' +
      '<div class="island-star-label">' + draw(options, 'star') + '<span>我的星星罐</span></div>' +
      '<div class="island-balance"><strong data-testid="available-points">' + total.available + '</strong><span>颗星</span></div>' +
      '<div class="island-pills"><span class="island-pill">今日 +' + summary.todayEarned + '</span><span class="island-pill is-blue">累计 <b data-testid="earned-points">' + total.earned + '</b></span></div></button>';
    var hero = '<section class="island-hero points-wallet" aria-label="我的星星罐"><div class="island-hero-top">' + balanceBtn + starMascotSvg() + '</div>' +
      wishlistGoal(options, options.state, total.available) + '</section>';
    var actions = '<div class="island-actions">' +
      button(options, 'child-point-request', draw(options, 'spark') + '<span>我做好事啦</span>', 'island-cta-earn', '', '申请加分') +
      button(options, 'child-tab', draw(options, 'gift') + '<span>心愿小铺</span>', 'island-cta-shop', 'shop', '进入心愿小铺') + '</div>';
    return '<section class="points-home child-home island-home-page" data-home-mode="points" aria-label="我的星光小岛"><h1 class="points-home-title">我的星光小岛</h1>' +
      '<div class="island-primary-col">' + hero + actions + (options.gameCard || '') + '</div>' +
      '<div class="island-feed-col">' + childRequestsSection(options, summary) + reminderDynamics(options) + recent(Object.assign({}, options, { childHeading: '最近收获' }), summary) + '</div></section>';
  }
  function categorySection(report, options, summary) {
    var rows = report.rows, periodLabel = summary && summary.periodLabel || '近 7 天', previousLabel = summary && summary.previousLabel || '上个 7 天';
    var heading = '<div class="points-section-heading"><h3>分类对比</h3>' +
      button(options, 'point-categories', '管理分类' + draw(options, 'chevron'), 'text-button points-section-link', '', '管理积分分类') + '</div>';
    var sort = options.sort || 'points';
    var controls = '<div class="week-category-controls">' + categorySwitch(options, 'week-cat-sort', '分类排序', sort, metrics.concat([['pointsDelta', '按环比']])) +
      button(options, 'week-cat-zeros', '含 0 分分类', 'week-zeros').replace('<button ', '<button role="switch" aria-checked="' + !!options.includeZeros + '" ') + '</div>';
    var sorted = rows.slice().sort(compareCategories(sort));
    if (options.includeZeros) sorted = sorted.concat(summary.zeroCategories);
    if (!sorted.length) return '<section class="points-summary-section points-categories">' + heading + controls +
      '<p class="points-summary-empty">' + (summary && summary.period !== '7' ? '这段时间暂无加分记录' : '这两周暂无加分记录') + '</p></section>';
    var mix = '';
    if (summary && summary.count) {
      var shown = rows.slice().sort(function (a, b) {
        return b.points - a.points || b.previousPoints - a.previousPoints;
      }).slice(0, trendMarkers.length);
      mix = categoryMix(summary, rows, shown);
    }
    var leading = rows.filter(function (row) { return row.categoryId && row.points > row.previousPoints; })
      .sort(function (a, b) { return (b.points - b.previousPoints) - (a.points - a.previousPoints) || b.points - a.points; })[0];
    var takeaway = '';
    if (leading) {
      var comparison = leading.previousCount ? '较' + previousLabel + ' +' + (leading.points - leading.previousPoints) + ' 分' : previousLabel + ' 0 分';
      takeaway = '<p class="points-category-insight"><span class="insight-tag">增长最多</span><strong>' + esc(categoryLabel(leading)) + '</strong><span>' + leading.points +
        ' 分 · ' + leading.count + ' 次（' + comparison + '）</span></p>';
    }
    var fewer = rows.reduce(function (best, row) {
      var drop = row.previousCount - row.count;
      return row.categoryId && drop > 0 && (!best || drop > best.previousCount - best.count) ? row : best;
    }, null);
    if (fewer) {
      var note = previousLabel + '记了 ' + fewer.previousCount + ' 次，' + periodLabel + '记了 ' + fewer.count + ' 次';
      takeaway += button(options, 'home-category', '<span><em class="insight-tag is-muted">频次减少</em><strong>' + esc(categoryLabel(fewer)) + '</strong> ' + fewer.previousCount + ' 次 → ' + fewer.count + ' 次</span>' + draw(options, 'chevron'),
        'points-category-change', fewer.categoryId, categoryLabel(fewer) + '，' + note + '，查看加分明细').replace('<button ', '<button id="week-frequency-drop" ');
    }
    var body = sorted.map(function (row) {
      var link = button(options, 'home-category', esc(categoryLabel(row)) + draw(options, 'chevron'), 'week-category-link', row.categoryId);
      var pointsChange = row.count && !row.previousCount ? '上期 0 分' : changeLabel(row);
      return '<tr><th scope="row">' + link + '</th><td><b>' + row.points + ' 分</b><small>' + esc(shareText(row.pointsShare)) +
        '</small></td><td>' + row.count + ' 次 · ' + row.activeDays + ' 天<small>次均 ' + (row.avgPoints == null ? '—' : row.avgPoints + ' 分') +
        '</small></td><td>' + row.previousPoints + ' 分<small>' + row.previousCount + ' 次</small></td><td>' + pointsChange +
        '<small>' + periodDeltaText(row.count, row.previousCount, '次') + '</small></td></tr>';
    }).join('');
    return '<section class="points-summary-section points-categories" aria-label="分类对比">' + heading + mix + takeaway + controls +
      '<table class="points-category-table"><caption>' + esc(previousLabel) + '：' + esc(dateLabel(report.previousFrom) + '至' + dateLabel(report.previousTo)) +
      '</caption><thead><tr><th scope="col">分类</th><th scope="col">本期积分</th><th scope="col">频次与次均</th><th scope="col">上期</th><th scope="col">环比</th></tr></thead><tbody>' +
      body + '</tbody></table></section>';
  }
  function weekRecord(options, record, zone, includeCategory, includeDate) {
    var time = M.calendarParts(record.at, zone).time, date = dateLabel(record.day);
    var meta = '<span class="points-week-record-meta"><time datetime="' + esc(record.at) + '">' + (includeDate ? date + ' ' : '') + time +
      '</time>' + (includeCategory ? ' · ' + esc(record.categoryName) : '') + '</span>';
    var content = '<span class="points-week-record-copy"><strong>' + esc(record.name) + '</strong>' + photoBadge(options, record.photoCount) +
      (record.reason ? '<span class="points-week-record-reason">' + esc(record.reason) + '</span>' : '') + meta +
      '</span><b class="' + (String(record.points).length > 8 ? 'points-small-amount' : '') + '">+' + record.points + '<small> 分</small></b>' + draw(options, 'chevron');
    return '<li>' + button(options, 'record-detail', content, 'points-record-link points-week-record-open', 'points:' + record.id,
      record.name + '，' + date + ' ' + time + '，加' + record.points + '分，查看详情') + '</li>';
  }
  function awardedPoints(records) { return records.reduce(function (sum, row) { return sum + row.points; }, 0); }

  function dailyDetail(options, summary, matches, includeCategory) {
    var expanded = false, hideEmpty = (summary.periodDays || 7) > 14;
    var dailyRows = summary.days.slice().reverse().map(function (day) {
      var records = matches ? day.records.filter(matches) : day.records;
      var points = matches ? awardedPoints(records) : day.points;
      var heading = '<span><b>' + esc(day.dateLabel) + '</b><small>' + day.label + '</small></span><span>' + records.length + '<small> 次</small></span><strong>+' + points + '<small> 分</small></strong>';
      if (!records.length) return hideEmpty ? '' : '<div class="points-summary-day is-empty"><div class="points-day-summary">' + heading + '</div></div>';
      var open = !expanded; expanded = true;
      var rows = records.map(function (record) { return weekRecord(options, record, summary.zone, includeCategory, false); }).join('');
      return '<details class="points-summary-day" data-date="' + esc(day.key) + '"' + (open ? ' open' : '') + '><summary class="points-day-summary">' + heading + draw(options, 'chevron') + '</summary><ol class="points-detail-records">' + rows + '</ol></details>';
    }).join('');
    return '<section class="points-summary-section"><h3>每日加分明细</h3>' +
      (dailyRows ? '<div class="points-summary-days">' + dailyRows + '</div>' : '<p class="points-summary-empty">这段时间暂无加分记录</p>') + '</section>';
  }
  function behaviorSummary(options, summary) {
    var emptyLabel = (summary.period === '7' ? '这 7 天' : (summary.periodLabel || '这段时间')) + '暂无加分记录';
    var ranked = summary.behaviors.slice(0, 5).map(function (group, index) {
      var content = '<span class="points-summary-rank" aria-hidden="true">' + (index + 1) + '</span><span class="points-behavior-copy"><strong>' +
        esc(group.name) + '</strong><small>' + esc(behaviorContext(group)) + '</small></span><span class="points-behavior-amount"><b>' + group.count +
        ' 次 · ' + group.days.length + ' 天</b><small>+' + group.points + ' 分</small></span>';
      return '<li>' + button(options, 'home-behavior', content, 'points-behavior-entry', group.key,
        group.name + '，' + behaviorContext(group) + '，' + group.days.length + ' 天里记了 ' + group.count + ' 次，查看加分明细') + '</li>';
    }).join('');
    return '<section class="points-summary-section"><h3>常获鼓励的行为</h3>' + (ranked ? '<ol class="points-summary-behaviors">' + ranked + '</ol>' : '<p class="points-summary-empty">' + esc(emptyLabel) + '</p>') + '</section>';
  }
  function selectedCategory(options, summary) {
    if (options.categoryId == null) return null;
    var found = summary.categoryReport.rows.find(function (row) { return row.categoryId === options.categoryId; });
    if (found) return found;
    // The last award can move to a different category while its detail is open.
    var saved = options.state && M.pointCategories(options.state).find(function (row) { return row.id === options.categoryId; });
    return { categoryId: options.categoryId, name: saved ? saved.name : options.categoryId ? '所选分类' : '未分类',
      points: 0, count: 0, previousPoints: 0, previousCount: 0, dailyPoints: new Array(summary.days.length).fill(0) };
  }
  function selectedBehavior(options, summary) {
    var key = options.behaviorKey;
    if (key == null) return null;
    var found = summary.behaviors.find(function (group) { return group.key === key; });
    if (found) return found;
    // Keep an open filter scoped when its last record rolls into the preceding week.
    var previous = summary.previous.records.find(function (row) { return behaviorKey(row) === key; });
    var custom = key.indexOf('custom:') === 0;
    var item = !custom && options.state && options.state.pointItems.find(function (row) { return 'item:' + row.id === key; });
    return { key: key, name: previous ? previous.name : custom ? key.slice('custom:'.length) : item ? item.name : '所选行为',
      points: 0, count: 0, days: [], source: custom ? '自定义加分' : '常用行为', description: '' };
  }
  function weekFilter(report, selected, behavior) {
    var rows = report.rows;
    if (selected && rows.indexOf(selected) === -1) rows = rows.concat([selected]);
    if (!rows.length && !behavior) return '';
    var choices = rows.map(function (row) {
      return '<option value="category:' + esc(row.categoryId) + '"' + (row === selected ? ' selected' : '') + '>' + esc(categoryLabel(row)) + '</option>';
    }).join('');
    if (behavior) choices += '<option value="behavior:' + esc(behavior.key) + '" selected>行为 · ' + esc(behavior.name) + '</option>';
    return '<label class="points-week-filter" for="home-week-filter"><span class="sr-only">查看记录</span><select id="home-week-filter" aria-label="按分类或行为筛选"><option value="">全部分类</option>' + choices + '</select></label>';
  }
  function scopedDetail(options, summary, category, behavior) {
    var selected = behavior || category, report = summary.categoryReport;
    var periodLabel = summary.periodLabel || '近 7 天', previousLabel = summary.previousLabel || '上个 7 天';
    var matches = behavior ? function (row) { return behaviorKey(row) === behavior.key; } :
      function (row) { return row.categoryId === category.categoryId; };
    var prior = summary.previous.records.filter(matches);
    var savedCat = !behavior && category && options.state && category.categoryId ? M.pointCategories(options.state).find(function (row) { return row.id === category.categoryId; }) : null;
    var detail = '<section class="trend-focus" aria-label="' + esc(categoryLabel(selected)) + (behavior ? '行为明细' : '分类明细') + '"><h3>' + esc(categoryLabel(selected)) + '</h3>' +
      (savedCat && savedCat.note ? '<p class="trend-category-note">' + esc(savedCat.note) + '</p>' : '') +
      (behavior ? '<p>' + esc(behaviorContext(behavior)) + '</p>' : '') + '<p><strong>' + selected.points + ' 分</strong><span>' + esc(periodLabel) + '记了 ' +
      selected.count + ' 次' + (behavior ? '，共 ' + behavior.days.length + ' 天' : '') + '</span></p><p class="trend-previous">' + esc(previousLabel) + '（' +
      esc(formatRangeLabel(report.previousFrom, report.previousTo)) + '）记录了 ' + awardedPoints(prior) + ' 分，' + prior.length + ' 次。</p>' +
      (category && (summary.periodDays || 7) <= 14 ? lineChart(summary, [category]) : '') + '</section>';
    detail += dailyDetail(options, summary, matches, !!behavior);
    if (prior.length) {
      var records = prior.map(function (row) { return weekRecord(options, row, summary.zone, !!behavior, true); }).join('');
      detail += '<details class="points-summary-day points-prior-records" data-date="' + esc(report.previousFrom) +
        '"><summary>查看' + esc(previousLabel) + '的 ' + prior.length + ' 笔加分</summary><ol class="points-detail-records">' + records + '</ol></details>';
    }
    return detail;
  }
  function summaryBody(options) {
    var summary = summaryFor(options), report = summary.categoryReport, behavior = selectedBehavior(options, summary);
    var category = behavior ? null : selectedCategory(options, summary);
    var activeTab = ['overview', 'behaviors', 'daily'].indexOf(options.weekTab) >= 0 ? options.weekTab : 'overview';
    var topBar = '<div class="points-week-top"><span class="points-summary-range">' + esc(dateLabel(summary.from) + ' — ' + dateLabel(summary.to)) + '</span>' + weekFilter(report, category, behavior) + '</div>';
    var detail;
    if (behavior || category) {
      detail = scopedDetail(options, summary, category, behavior);
    } else {
      var tabDefs = [['overview', '概览'], ['behaviors', '常获行为'], ['daily', '每日明细']];
      var tabBar = '<div class="day-tabs week-tabs" role="group" aria-label="' + esc((summary.periodLabel || '七日') + '小结模块') + '">' + tabDefs.map(function (tab) {
        var selected = activeTab === tab[0];
        return button(options, 'week-tab', tab[1], 'day-tab' + (selected ? ' active' : ''), tab[0], tab[1]).replace('<button ', '<button aria-pressed="' + selected + '" ');
      }).join('') + '</div>';
      var overviewPanel = '<div class="week-tab-panel" data-week-panel="overview"' + (activeTab === 'overview' ? '' : ' hidden') + '>' +
        weekStats(summary, false) + categorySection(report, options, summary) + '</div>';
      var behaviorsPanel = '<div class="week-tab-panel" data-week-panel="behaviors"' + (activeTab === 'behaviors' ? '' : ' hidden') + '>' +
        behaviorSummary(options, summary) + '</div>';
      var dailyPanel = '<div class="week-tab-panel" data-week-panel="daily"' + (activeTab === 'daily' ? '' : ' hidden') + '>' +
        dailyDetail(options, summary, null, true) + '</div>';
      detail = tabBar + overviewPanel + behaviorsPanel + dailyPanel;
    }
    var filter = behavior ? 'behavior:' + behavior.key : category ? 'category:' + category.categoryId : '';
    return '<div class="points-week-detail" data-testid="home-week-summary" data-week-filter="' + esc(filter) + '" data-week-tab="' + esc(activeTab) + '">' + topBar + detail +
      '<p class="points-summary-footnote">仅统计加分记录</p>' + button(options, 'records', draw(options, 'list') + '<span>查看全部积分记录</span>', 'btn outline full points-summary-records') + '</div>';
  }

  return { analyze: analyze, render: render, renderChild: renderChild, reminderDynamics: reminderDynamics, categoryTrend: categoryTrend, otherCategoriesBody: otherCategoriesBody, summaryBody: summaryBody, templateCategoryLabels: templateCategoryLabels, resolvePeriod: resolvePeriod };
}));
