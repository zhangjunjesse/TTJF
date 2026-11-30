/* A lightweight points home. Dates and balances follow the shared domain model. */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./model.js'));
  else root.FamilyHomePoints = factory(root.FamilyModel);
}(typeof window !== 'undefined' ? window : this, function (M) {
  'use strict';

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
          positive: source[0] === 'points', kindLabel: kindLabel(source[0]) });
      });
    });
    // Only equal recorded times use saved action order. Unmatched legacy rows follow
    // matched rows, then keep category priority and newest append within each ledger.
    // Category priority is a display fallback, not an inferred cross-ledger chronology.
    rows.sort(function (a, b) { return b.timestamp - a.timestamp || b.actionIndex - a.actionIndex || a.sourceOrder - b.sourceOrder || b.order - a.order; });
    return rows;
  }
  function groupBehaviors(records, pointItems) {
    var byKey = Object.create(null), names = Object.create(null), items = Object.create(null), groups = [];
    pointItems.forEach(function (item) { items[item.id] = item; });
    records.forEach(function (record) {
      // Separate templates stay separate even when their saved names match.
      var key = record.itemId ? 'item:' + record.itemId : 'custom:' + record.name;
      var at = new Date(record.at).getTime(), group = byKey[key];
      if (!group) {
        group = { key: key, itemId: record.itemId || '', name: record.name, count: 0, points: 0, latest: -Infinity, reason: '' };
        byKey[key] = group; groups.push(group);
      }
      group.count += 1; group.points += record.points;
      if (at > group.latest) { group.latest = at; group.name = record.name; group.reason = record.reason || ''; }
    });
    groups.sort(function (a, b) { return b.count - a.count || b.points - a.points || b.latest - a.latest || a.key.localeCompare(b.key); });
    groups.forEach(function (group) { names[group.name] = (names[group.name] || 0) + 1; });
    groups.forEach(function (group) {
      var item = items[group.itemId];
      group.source = group.itemId ? '常用行为' : '自定义加分';
      group.description = group.itemId && item ? item.reason : group.reason;
      if (names[group.name] > 1 && group.itemId) {
        group.description = (item ? '默认 +' + item.points + ' 分' : '原常用项') + (group.description ? ' · ' + group.description : '');
      } else if (item && !group.description) group.description = '默认 +' + item.points + ' 分';
    });
    return groups;
  }

  function analyze(options) {
    options = options || {};
    var state = options.state, zone = options.zone, now = options.now === undefined ? new Date() : options.now;
    var today = M.dateKey(options.today === undefined ? now : options.today, zone), totals = M.totals(state), ledger = ledgerRecords(state);
    var days = [], byDay = Object.create(null), records = [], earned = 0, count = 0, activeDays = 0;
    for (var i = -6; i <= 0; i += 1) {
      var key = M.addDays(today, i, zone), parts = M.calendarParts(key, zone);
      var day = { key: key, label: i === 0 ? '今天' : '周' + ['日', '一', '二', '三', '四', '五', '六'][parts.weekday],
        dateLabel: dateLabel(key), shortDate: shortDate(key), points: 0, count: 0, records: [] };
      byDay[key] = days.length; days.push(day);
    }
    var report = M.categoryAnalysis(state, today, 7, zone || null);
    var categories = new Map(report.rows.map(function (row) {
      row.dailyPoints = new Array(days.length).fill(0);
      return [row.categoryId, row];
    }));
    var startAt = new Date(M.calendarTimestamp(days[0].key, '00:00', zone)).getTime();
    var endAt = new Date(M.calendarTimestamp(M.addDays(today, 1, zone), '00:00', zone)).getTime();
    // Daily detail and behavior metadata inherit the same newest-first ledger order.
    ledger.forEach(function (record) {
      if (record.kind !== 'points') return;
      var timestamp = record.timestamp;
      if (timestamp < startAt || timestamp >= endAt) return;
      var index = byDay[M.dateKey(record.at, zone)], day = days[index], category = categories.get(record.categoryId);
      category.dailyPoints[index] += record.points;
      day.points += record.points; day.count += 1; earned += record.points; count += 1; records.push(record);
      day.records.push({ id: record.id, itemId: record.itemId, categoryId: record.categoryId, categoryName: category.name,
        name: record.name, reason: record.reason, points: record.points, at: record.at, photoCount: record.photoCount, timestamp: timestamp });
    });
    days.forEach(function (day) {
      if (day.count) activeDays += 1;
    });
    return { today: today, zone: zone, from: days[0].key, to: today, rangeLabel: shortDate(days[0].key) + ' — ' + shortDate(today),
      totals: totals, earned: earned, count: count, activeDays: activeDays, todayEarned: days[6].points, todayCount: days[6].count,
      categoryReport: report,
      days: days, behaviors: groupBehaviors(records, state.pointItems), recent: ledger.slice(0, 3).map(function (row) {
        var parts = M.calendarParts(row.at, zone);
        row.day = parts.date;
        row.dayLabel = parts.date === today ? '今天' : parts.date === days[5].key ? '昨天' : dateLabel(parts.date);
        row.clock = parts.time;
        row.timeLabel = row.dayLabel + ' ' + row.clock;
        return row;
      }) };
  }
  function summaryFor(options) { return options.summary || analyze(options); }
  function amountClass(value) { return String(value).length > 7 ? ' points-amount-long' : ''; }

  function wallet(options, summary) {
    var total = summary.totals;
    var balances = '<span class="points-balance-row"><span>历史总积分</span><strong class="points-total" data-testid="earned-points">' + total.earned + '</strong></span>' +
      '<span class="points-balance-row points-available"><span>可兑换积分</span><strong data-testid="available-points">' + total.available + '</strong></span>';
    var label = '历史总积分' + total.earned + '，可兑换积分' + total.available + '，查看积分记录';
    var today = '<div class="points-today"><span class="points-today-label">今日获得</span><strong class="points-today-score' + amountClass(summary.todayEarned) + '"><span class="points-score-sign">+</span>' + summary.todayEarned + '<small>分</small></strong>' +
      '<span class="points-today-count">' + summary.todayCount + ' 次加分</span></div>';
    return '<section class="points-wallet points-paper" aria-label="积分操作"><div class="points-wallet-values">' + today +
      button(options, 'records', balances, 'points-balance-entry', '', label) + '</div><div class="points-main-actions">' +
      button(options, 'add-points', draw(options, 'plus') + '<span>加分</span>', 'btn primary points-add', '', '加分') +
      button(options, 'jump-rewards', draw(options, 'gift') + '<span>兑换礼品</span>', 'btn points-redeem', '', '礼品兑换') + '</div></section>';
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
  function lineChart(days, rows) {
    var maximum = Math.max.apply(null, rows.map(function (row) { return Math.max.apply(null, row.dailyPoints); }));
    if (!maximum) return '';
    var ceiling = chartCeiling(maximum), intervals = days.length - 1;
    var lines = rows.map(function (row, series) {
      var values = row.dailyPoints.map(function (n) { return Number(((1 - n / ceiling) * 100).toFixed(3)); });
      var points = values.map(function (y, index) { return index + ',' + y; }).join(' ');
      var markers = values.map(function (y, index) {
        if (!row.dailyPoints[index]) return '';
        return '<svg x="' + (index / intervals * 100) + '%" y="' + y + '%" width="1" height="1" overflow="visible">' + trendMarkers[series] + '</svg>';
      }).join('');
      return '<g class="trend-series-' + series + '"><svg width="100%" height="100%" viewBox="0 0 ' + intervals + ' 100" preserveAspectRatio="none" overflow="visible">' +
        '<polyline vector-effect="non-scaling-stroke" points="' + points + '"/></svg>' + markers + '</g>';
    }).join('');
    var readings = rows.map(function (row) {
      return row.name + '。' + row.dailyPoints.map(function (n, i) { return days[i].dateLabel + ' ' + n + ' 分'; }).join('，');
    }).join('。');
    var dates = days.map(function (day, index) {
      return '<time datetime="' + esc(day.key) + '">' + (index === intervals ? '今天' : esc(day.shortDate)) + '</time>';
    }).join('');
    return '<figure class="points-trend-chart"><div class="trend-y" aria-hidden="true"><span>' + axisNumber(ceiling) + '分</span><span>' + axisNumber(ceiling / 2) + '</span><span>0</span></div>' +
      '<svg class="trend-plot" role="img" aria-label="' + esc('每日分类获分。' + readings) + '">' +
      '<g class="trend-grid"><line x2="100%"/><line y1="50%" y2="50%" x2="100%"/><line y1="100%" y2="100%" x2="100%"/></g>' + lines +
      '</svg><div class="trend-x" aria-hidden="true">' + dates + '</div></figure>';
  }
  function changeLabel(row) {
    var diff = row.points - row.previousPoints;
    return diff === 0 ? '持平' : (diff > 0 ? '+' : '−') + Math.abs(diff) + ' 分';
  }
  function trendEntry(options, row, series) {
    var key = '<svg class="trend-key trend-series-' + series + '" viewBox="0 0 24 12" aria-hidden="true"><line x1="1" y1="6" x2="23" y2="6"/><g transform="translate(12 6)">' + trendMarkers[series] + '</g></svg>';
    var label = row.name + '，近 7 天 ' + row.points + ' 分，前 7 天 ' + row.previousPoints + ' 分，查看每日加分明细';
    var content = '<span class="trend-category">' + key + '<span>' + esc(row.name) + '</span></span><strong>' + row.points + ' 分</strong><span class="trend-change">' + changeLabel(row) + '</span>' + draw(options, 'chevron');
    return '<li>' + button(options, 'home-category', content, 'trend-entry', row.categoryId, label) + '</li>';
  }
  function categoryTrend(options) {
    var summary = summaryFor(options), rows = summary.categoryReport.rows;
    var heading = '<header class="trend-heading"><div><h2>分类积分趋势</h2><p>近 7 天 · ' + esc(summary.rangeLabel) + '</p></div>' +
      button(options, 'home-week', '七日小结' + draw(options, 'chevron'), 'trend-more', '', '查看最近七天积分分类小结') + '</header>';
    var body;
    if (summary.count) {
      var shown = rows.slice().sort(function (a, b) {
        return b.points - a.points || b.previousPoints - a.previousPoints;
      }).slice(0, trendMarkers.length);
      body = lineChart(summary.days, shown) + '<div class="trend-legend-heading" aria-hidden="true"><span>分类</span><span>近 7 天</span><span>较前 7 天</span></div>' +
        '<ul class="trend-legend">' + shown.map(function (row, i) { return trendEntry(options, row, i); }).join('') + '</ul>';
      var leading = shown[0];
      if (leading.categoryId) body += '<p class="trend-observation">近 7 天记录了 ' + leading.count + ' 次「' + esc(leading.name) + '」，前 7 天记录了 ' + leading.previousCount + ' 次。</p>';
      if (rows.length > shown.length) body += '<p class="trend-limit">显示近 7 天积分最多的 ' + shown.length + ' 类。' +
        button(options, 'home-all-categories', '查看全部 ' + rows.length + ' 类', 'trend-all') + '</p>';
    } else {
      var previous = rows.reduce(function (sum, row) { return sum + row.previousPoints; }, 0);
      body = '<div class="trend-empty"><strong>这 7 天还没有加分记录</strong><p>' + (previous ? '前 7 天共记了 ' + previous + ' 分，可在小结里查看分类。' : '记下一笔加分，就能看到对应分类的每日变化。') + '</p></div>';
    }
    return '<section class="points-trend" aria-label="分类积分趋势">' + heading + body + '</section>';
  }
  function photoCount(count) { return count ? '<span class="points-record-photo-count">' + count + ' 张照片</span>' : ''; }
  function recentEntry(options, row) {
    var detail = row.positive ? row.reason : row.kindLabel + (row.reason ? ' · ' + row.reason : '');
    var amountClass = row.positive ? 'is-earned' : 'is-spent';
    if (String(row.points).length > 6) amountClass += ' points-small-amount';
    var content = '<time class="points-record-time" datetime="' + esc(row.at) + '" aria-label="' + esc(row.timeLabel) + '">' + esc(row.clock) + '</time>' +
      '<span class="points-record-copy"><strong>' + esc(row.name) + '</strong>' + (detail ? '<span class="points-record-reason">' + esc(detail) + '</span>' : '') + photoCount(row.photoCount) + '</span>' +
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
    return '<section class="points-recent points-paper" aria-labelledby="points-recent-heading"><div class="points-section-heading"><h2 id="points-recent-heading">最近记录</h2>' +
      button(options, 'records', draw(options, 'chevron'), 'text-button points-section-link', '', '查看全部积分记录') + '</div>' +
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
  function render(options) {
    var summary = summaryFor(options);
    return '<section class="points-home" data-home-mode="points" aria-label="积分首页"><h1 class="points-home-title">成长积分册</h1>' +
      wallet(options, summary) + categoryTrend(Object.assign({}, options, { summary: summary })) + recent(options, summary) + '</section>';
  }
  function categorySection(report, options) {
    var rows = report.rows;
    var heading = '<div class="points-section-heading"><h3>分类对比</h3>' +
      button(options, 'point-categories', '管理分类', 'text-button points-section-link') + '</div>';
    if (!rows.length) return '<section class="points-summary-section points-categories">' + heading +
      '<p class="points-summary-empty">这两周还没有加分记录。记一笔加分，就能在这里看到对应的分类。</p></section>';
    var leading = rows.filter(function (row) { return row.categoryId && row.points > row.previousPoints; })
      .sort(function (a, b) { return (b.points - b.previousPoints) - (a.points - a.previousPoints) || b.points - a.points; })[0];
    var takeaway = '';
    if (leading) {
      var comparison = leading.previousCount ? '比前 7 天多 ' + (leading.points - leading.previousPoints) + ' 分。' : '前 7 天没有这类加分记录。';
      takeaway = '<p class="points-category-insight"><strong>' + esc(leading.name) + '</strong>近 7 天获得 ' + leading.points +
        ' 分，记录了 ' + leading.count + ' 次。' + comparison + '</p>';
    }
    var body = rows.map(function (row) {
      return '<tr><th scope="row">' + esc(row.name) + '</th><td><b>' + row.points + ' 分</b><small>' + row.count +
        ' 次</small></td><td>' + row.previousPoints + ' 分<small>' + row.previousCount + ' 次</small></td><td>' +
        changeLabel(row) + '</td></tr>';
    }).join('');
    var unclassified = rows.some(function (row) { return !row.categoryId; });
    return '<section class="points-summary-section points-categories" aria-label="分类对比">' + heading + takeaway +
      '<table class="points-category-table"><caption>前 7 天为' + esc(dateLabel(report.previousFrom) + '至' + dateLabel(report.previousTo)) +
      '</caption><thead><tr><th scope="col">分类</th><th scope="col">近 7 天</th><th scope="col">前 7 天</th><th scope="col">分数变化</th></tr></thead><tbody>' +
      body + '</tbody></table>' + (unclassified ? '<p class="points-summary-explainer">未分类的记录可以在加分详情中补选分类。</p>' : '') + '</section>';
  }
  function dailyDetail(options, summary, category) {
    var expanded = false;
    var dailyRows = summary.days.slice().reverse().map(function (day, index) {
      var records = category ? day.records.filter(function (row) { return row.categoryId === category.categoryId; }) : day.records;
      var points = category ? category.dailyPoints[summary.days.length - 1 - index] : day.points;
      var heading = '<span><b>' + esc(day.dateLabel) + '</b><small>' + day.label + '</small></span><span>' + records.length + '<small> 次</small></span><strong>+' + points + '<small> 分</small></strong>';
      if (!records.length) return '<div class="points-summary-day is-empty"><div class="points-day-summary">' + heading + '</div></div>';
      var open = !expanded; expanded = true;
      var rows = records.map(function (record) {
        var time = M.calendarParts(record.at, summary.zone).time;
        var meta = '<span class="points-week-record-meta"><time datetime="' + esc(record.at) + '">' + time + '</time>' + (category ? '' : ' · ' + esc(record.categoryName)) + '</span>';
        var content = '<span class="points-week-record-copy"><strong>' + esc(record.name) + '</strong>' + (record.reason ? '<span class="points-week-record-reason">' + esc(record.reason) + '</span>' : '') + photoCount(record.photoCount) + meta + '</span><b class="' + (String(record.points).length > 8 ? 'points-small-amount' : '') + '">+' + record.points + '<small> 分</small></b>' + draw(options, 'chevron');
        return '<li>' + button(options, 'record-detail', content, 'points-record-link points-week-record-open', 'points:' + record.id, record.name + '，' + day.dateLabel + ' ' + time + '，加' + record.points + '分，查看详情') + '</li>';
      }).join('');
      return '<details class="points-summary-day" data-date="' + esc(day.key) + '"' + (open ? ' open' : '') + '><summary class="points-day-summary">' + heading + draw(options, 'chevron') + '</summary><ol class="points-detail-records">' + rows + '</ol></details>';
    }).join('');
    return '<section class="points-summary-section"><h3>每日加分明细</h3><div class="points-summary-days">' + dailyRows + '</div></section>';
  }
  function behaviorSummary(summary) {
    var ranked = summary.behaviors.slice(0, 5).map(function (group, index) {
      return '<li><span class="points-summary-rank" aria-hidden="true">' + (index + 1) + '</span><div><strong>' + esc(group.name) + '</strong><small>' + esc(group.source + (group.description ? ' · ' + group.description : '')) + '</small></div><span><b>' + group.count + ' 次</b><small>+' + group.points + ' 分</small></span></li>';
    }).join('');
    return '<section class="points-summary-section"><h3>常获鼓励的行为</h3>' + (ranked ? '<ol class="points-summary-behaviors">' + ranked + '</ol><p class="points-summary-explainer">按加分次数展示前 5 项。不同常用项分别统计，自定义加分按名称合并。</p>' : '<p class="points-summary-empty">这 7 天暂无加分记录</p>') + '</section>';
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
  function categoryFilter(report, selected) {
    var rows = report.rows;
    if (selected && rows.indexOf(selected) === -1) rows = rows.concat([selected]);
    if (!rows.length) return '';
    var choices = rows.map(function (row) {
      return '<option value="category:' + esc(row.categoryId) + '"' + (row === selected ? ' selected' : '') + '>' + esc(row.name) + '</option>';
    }).join('');
    return '<label class="points-week-filter" for="home-week-filter">查看分类<select id="home-week-filter"><option value="">全部分类</option>' + choices + '</select></label>';
  }
  function summaryBody(options) {
    var summary = summaryFor(options), report = summary.categoryReport, selected = selectedCategory(options, summary);
    var range = '<p class="points-summary-range">' + esc(dateLabel(summary.from) + ' — ' + dateLabel(summary.to)) + '<span>含今天的最近 7 天</span></p>';
    var detail;
    if (selected) {
      detail = '<section class="trend-focus" aria-label="' + esc(selected.name) + '分类明细"><h3>' + esc(selected.name) + '</h3><p><strong>' + selected.points + ' 分</strong><span>近 7 天记了 ' + selected.count + ' 次</span></p>' +
        '<p class="trend-previous">前 7 天（' + esc(shortDate(report.previousFrom) + ' — ' + shortDate(report.previousTo)) + '）记录了 ' + selected.previousPoints + ' 分，' + selected.previousCount + ' 次。</p>' +
        lineChart(summary.days, [selected]) + '</section>' + dailyDetail(options, summary, selected);
    } else {
      detail = '<div class="points-summary-stats"><div><strong class="' + (String(summary.earned).length > 8 ? 'points-small-amount' : '') + '">+' + summary.earned + '</strong><span>获得积分</span></div><div><strong>' + summary.count + '</strong><span>加分次数</span></div><div><strong>' + summary.activeDays + '<small> / 7</small></strong><span>有加分的天数</span></div></div>' +
        categorySection(report, options) + dailyDetail(options, summary) + behaviorSummary(summary);
    }
    return '<div class="points-week-detail" data-testid="home-week-summary" data-week-filter="' + (selected ? 'category:' + esc(selected.categoryId) : '') + '">' + range + categoryFilter(report, selected) + detail +
      '<p class="points-summary-footnote">小结只统计加分，兑换礼品和购买道具请查看积分记录。</p>' + button(options, 'records', draw(options, 'list') + '<span>查看全部积分记录</span>', 'btn outline full points-summary-records') + '</div>';
  }

  return { analyze: analyze, render: render, categoryTrend: categoryTrend, summaryBody: summaryBody, templateCategoryLabels: templateCategoryLabels };
}));
