'use strict';
const { createECDH } = require('node:crypto');
const https = require('node:https');
const { finished } = require('node:stream/promises');
const webPush = require('web-push');
const { validPushEndpoint } = require('./push-subscriptions.cjs');

function webPushFromEnv(env) {
  const subject = env.WEB_PUSH_SUBJECT, publicKey = env.WEB_PUSH_PUBLIC_KEY, privateKey = env.WEB_PUSH_PRIVATE_KEY;
  if (!subject && !publicKey && !privateKey) return null;
  try {
    const contact = new URL(subject);
    if (!['https:', 'mailto:'].includes(contact.protocol) || contact.username || contact.password ||
        (contact.protocol === 'mailto:' && !contact.pathname.includes('@'))) throw new Error();
    if (!/^[A-Za-z0-9_-]{43}$/.test(privateKey) || !/^[A-Za-z0-9_-]{87}$/.test(publicKey)) throw new Error();
    const pair = createECDH('prime256v1');
    pair.setPrivateKey(Buffer.from(privateKey, 'base64url'));
    if (pair.getPublicKey().toString('base64url') !== publicKey) throw new Error();
  } catch {
    throw new Error('Invalid Web Push configuration. Set WEB_PUSH_SUBJECT and a matching WEB_PUSH_PUBLIC_KEY / WEB_PUSH_PRIVATE_KEY pair.');
  }
  const vapidDetails = { subject, publicKey, privateKey };
  return {
    publicKey,
    send(subscription, payload) {
      if (!validPushEndpoint(subscription.endpoint)) throw new Error('Unsupported Web Push endpoint');
      const signal = AbortSignal.timeout(8000);
      const { endpoint, headers, method, body } = webPush.generateRequestDetails(subscription, JSON.stringify(payload), {
        vapidDetails, TTL: 60, urgency: 'high'
      });
      const url = new URL(endpoint);
      return new Promise((resolve, reject) => {
        const req = https.request({ hostname: url.hostname, path: url.pathname + url.search, headers, method, signal }, res => {
          const complete = finished(res, { writable: false, cleanup: true });
          res.resume();
          complete.then(() => {
            if (res.statusCode >= 200 && res.statusCode < 300) return resolve();
            reject(Object.assign(new Error('Push provider rejected delivery'), { statusCode: res.statusCode }));
          }, reject);
        });
        req.on('error', reject);
        req.end(body);
      });
    }
  };
}

module.exports = { webPushFromEnv };
