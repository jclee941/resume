/**
 * @typedef {{
 *   prepare(query: string): {
 *     bind(...values: unknown[]): {
 *       run(): Promise<unknown>;
 *       first?: () => Promise<Record<string, unknown> | null>;
 *       all(): Promise<{ results?: unknown[] }>;
 *     };
 *   };
 * }} D1DatabaseLike
 *
 * @typedef {{
 *   prepare(query: string): {
 *     bind(...values: unknown[]): {
 *       first?: () => Promise<Record<string, unknown> | null>;
 *       run?: () => Promise<unknown>;
 *     };
 *   };
 * }} ReceiptDbLike
 */

/**
 * @typedef {{
 *   get(key: string, type?: string): Promise<Record<string, unknown> | null>;
 *   put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
 * }} KvNamespaceLike
 */

/**
 * @typedef {Object} NotificationService
 * @property {{ JOB_DB: D1DatabaseLike; SESSIONS: KvNamespaceLike }} env
 * @property {Record<string, unknown>} preferences
 * @property {() => Promise<boolean>} [ensurePreferencesLoaded]
 */

/**
 * @typedef {Object} NotificationHistoryRecord
 * @property {string} id
 * @property {string} eventType
 * @property {unknown} [data]
 * @property {string[]} [channels]
 * @property {string} timestamp
 * @property {string} status
 * @property {unknown} [results]
 */

/**
 * @typedef {Object} HistoryOptions
 * @property {number} [limit]
 * @property {string} [eventType]
 * @property {string} [startDate]
 * @property {string} [endDate]
 */

/**
 * @param {NotificationService} service
 * @param {NotificationHistoryRecord} record
 * @returns {Promise<void>}
 */
export async function saveNotificationHistory(service, record) {
  if (!service.env.JOB_DB) return;

  try {
    await service.env.JOB_DB.prepare(
      `
        INSERT INTO notification_history (
          id, event_type, data, channels, timestamp, status, results
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `
    )
      .bind(
        record.id,
        record.eventType,
        JSON.stringify(record.data),
        JSON.stringify(record.channels),
        record.timestamp,
        record.status,
        JSON.stringify(record.results)
      )
      .run();
  } catch (error) {
    console.error('[NotificationService] Save history error:', error);
    throw error;
  }
}

/**
 * @param {NotificationService} service
 * @param {HistoryOptions} [options]
 * @returns {Promise<unknown[]>}
 */
export async function getNotificationHistory(service, options = {}) {
  const { limit = 50, eventType, startDate, endDate } = options;

  let sql = 'SELECT * FROM notification_history WHERE 1=1';
  /** @type {(string | number)[]} */
  const params = [];

  if (eventType) {
    sql += ' AND event_type = ?';
    params.push(eventType);
  }

  if (startDate) {
    sql += ' AND timestamp >= ?';
    params.push(startDate);
  }

  if (endDate) {
    sql += ' AND timestamp <= ?';
    params.push(endDate);
  }

  sql += ' ORDER BY timestamp DESC LIMIT ?';
  params.push(limit);

  const result = await service.env.JOB_DB.prepare(sql)
    .bind(...params)
    .all();
  return result.results || [];
}

/**
 * @param {NotificationService} service
 * @param {string} eventType
 * @param {Record<string, unknown>} preferences
 * @returns {Promise<{ success: boolean; reason?: string }>}
 */
export async function updatePreferences(service, eventType, preferences) {
  if (!service.preferences[eventType]) {
    return { success: false, reason: 'invalid_event_type' };
  }

  const loaded =
    typeof service.ensurePreferencesLoaded === 'function'
      ? await service.ensurePreferencesLoaded()
      : await loadPreferences(service);
  if (!loaded) {
    return { success: false, reason: 'preferences_load_failed' };
  }

  const nextPreferences = { ...preferences };
  if (Array.isArray(nextPreferences.channels)) {
    nextPreferences.channels = [
      ...new Set(
        nextPreferences.channels
          .filter((ch) => typeof ch === 'string')
          .map((ch) => (ch === 'telegram' ? 'slack' : ch))
      ),
    ];
  }

  const current =
    typeof service.preferences[eventType] === 'object' && service.preferences[eventType] !== null
      ? /** @type {Record<string, unknown>} */ (service.preferences[eventType])
      : {};
  service.preferences[eventType] = { ...current, ...nextPreferences };

  await service.env.SESSIONS.put(
    'config:notification:preferences',
    JSON.stringify(service.preferences),
    { expirationTtl: 86400 * 30 }
  );

  return { success: true };
}

/**
 * @param {NotificationService} service
 * @returns {Promise<boolean>}
 */
export async function loadPreferences(service) {
  if (!service.env?.SESSIONS?.get) return true;
  try {
    const saved = await service.env.SESSIONS.get('config:notification:preferences', 'json');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return true;
    for (const [eventType, pref] of Object.entries(saved)) {
      if (!(eventType in service.preferences)) continue;
      if (!pref || typeof pref !== 'object' || Array.isArray(pref)) continue;
      const prefObj = /** @type {Record<string, unknown>} */ (pref);
      const hasEnabled = typeof prefObj.enabled === 'boolean';
      const hasChannels = Array.isArray(prefObj.channels);
      if (!hasEnabled && !hasChannels) continue;
      const existing =
        typeof service.preferences[eventType] === 'object' &&
        service.preferences[eventType] !== null
          ? /** @type {Record<string, unknown>} */ (service.preferences[eventType])
          : {};
      /** @type {Record<string, unknown>} */
      const next = { ...existing };
      if (hasEnabled) {
        next.enabled = prefObj.enabled;
      }
      if (hasChannels) {
        next.channels = [
          ...new Set(
            /** @type {unknown[]} */ (prefObj.channels)
              .filter((ch) => typeof ch === 'string')
              .map((ch) => (ch === 'telegram' ? 'slack' : ch))
          ),
        ];
      }
      service.preferences[eventType] = next;
    }
    return true;
  } catch (error) {
    console.error('[NotificationService] Load preferences error:', error);
    return false;
  }
}

/**
 * @param {ReceiptDbLike | null | undefined} db
 * @param {string} receiptId
 * @returns {Promise<boolean>}
 */
export async function hasSuccessfulReceipt(db, receiptId) {
  if (!db?.prepare) return false;
  const bound = db.prepare('SELECT status FROM notification_history WHERE id = ?').bind(receiptId);
  if (typeof bound.first !== 'function') return false;
  const receipt = await bound.first();
  return receipt?.status === 'success';
}

/**
 * @param {ReceiptDbLike | null | undefined} db
 * @param {{
 *   id: string;
 *   eventType: string;
 *   data: Record<string, unknown>;
 *   channels: string[];
 *   status: string;
 *   results: Record<string, unknown>;
 * }} entry
 * @returns {Promise<void>}
 */
export async function saveDeliveryReceipt(db, entry) {
  if (!db?.prepare) return;
  const bound = db
    .prepare(
      `INSERT INTO notification_history (
        id, event_type, data, channels, timestamp, status, results
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        timestamp = excluded.timestamp,
        status = excluded.status,
        results = excluded.results
      WHERE notification_history.status != 'success'`
    )
    .bind(
      entry.id,
      entry.eventType,
      JSON.stringify(entry.data),
      JSON.stringify(entry.channels),
      new Date().toISOString(),
      entry.status,
      JSON.stringify(entry.results)
    );
  if (typeof bound.run !== 'function') return;
  await bound.run();
}
