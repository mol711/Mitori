import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { AnalysisRules, RuleSource, WorkspaceMap } from '../../shared/types.js';
import {
  exportRulesToRootApi,
  fetchRules,
  resetRulesApi,
  saveRulesApi,
} from '../lib/api.js';
import { t, type Lang } from '../lib/i18n.js';

interface RulesModalProps {
  open: boolean;
  rootId: string;
  allowRepoWrite: boolean;
  onClose: () => void;
  onApplied: (map: WorkspaceMap, notice: string) => void;
  onNotice: (notice: string) => void;
  lang: Lang;
}

type RulesTab = 'general' | 'patterns' | 'json';

export function RulesModal({
  open,
  rootId,
  allowRepoWrite,
  onClose,
  onApplied,
  onNotice,
  lang,
}: RulesModalProps) {
  const [rules, setRules] = useState<AnalysisRules | null>(null);
  const [source, setSource] = useState<RuleSource>('default');
  const [tab, setTab] = useState<RulesTab>('general');
  const [jsonText, setJsonText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    fetchRules()
      .then((res) => {
        setRules(res.rules);
        setSource(res.source);
        setJsonText(JSON.stringify(res.rules, null, 2));
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
      });
  }, [open]);

  if (!open) return null;

  const syncRules = (next: AnalysisRules) => {
    setRules(next);
    setJsonText(JSON.stringify(next, null, 2));
  };

  const handleSave = async () => {
    setError(null);
    setSaving(true);
    try {
      const payload =
        tab === 'json' ? (JSON.parse(jsonText) as AnalysisRules) : rules;
      if (!payload) return;
      const res = await saveRulesApi(payload);
      syncRules(res.rules);
      setSource(res.source);
      onApplied(res.map, t(lang, 'rulesSaved'));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setError(null);
    setSaving(true);
    try {
      const res = await resetRulesApi();
      syncRules(res.rules);
      setSource(res.source);
      onApplied(res.map, t(lang, 'rulesResetDone'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleExport = async () => {
    if (!rootId || !allowRepoWrite) return;
    if (!window.confirm(t(lang, 'confirmExportRules'))) return;
    setError(null);
    setSaving(true);
    try {
      const payload = tab === 'json' ? (JSON.parse(jsonText) as AnalysisRules) : rules;
      if (!payload) return;
      await exportRulesToRootApi(rootId, payload);
      onNotice(t(lang, 'rulesExported'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel rules-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header" style={{ justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <strong>{t(lang, 'rulesTitle')}</strong>
            <span className="badge">
              {t(lang, 'rulesSource')}: {source}
            </span>
          </div>
          <button type="button" className="btn" onClick={onClose} aria-label={t(lang, 'close')}>
            <X size={14} />
          </button>
        </div>

        <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)' }}>
          <div className="segmented">
            <button
              type="button"
              className={tab === 'general' ? 'active' : ''}
              onClick={() => setTab('general')}
            >
              {t(lang, 'rulesTabGeneral')}
            </button>
            <button
              type="button"
              className={tab === 'patterns' ? 'active' : ''}
              onClick={() => setTab('patterns')}
            >
              {t(lang, 'rulesTabPatterns')}
            </button>
            <button
              type="button"
              className={tab === 'json' ? 'active' : ''}
              onClick={() => {
                if (rules) setJsonText(JSON.stringify(rules, null, 2));
                setTab('json');
              }}
            >
              {t(lang, 'rulesTabJson')}
            </button>
          </div>
        </div>

        <div className="rules-body">
          {error && (
            <div className="warning-card high" style={{ marginBottom: 10, whiteSpace: 'pre-wrap' }}>
              {error}
            </div>
          )}

          {rules && tab === 'general' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <div className="section-label" style={{ marginBottom: 6 }}>
                  {t(lang, 'languagesLabel')}
                </div>
                <div className="rules-list">
                  {rules.languages.map((langCfg, idx) => (
                    <div key={langCfg.id} className="rules-row">
                      <label style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 110 }}>
                        <input
                          type="checkbox"
                          checked={langCfg.enabled}
                          onChange={(e) => {
                            const next = { ...rules, languages: [...rules.languages] };
                            next.languages[idx] = { ...langCfg, enabled: e.target.checked };
                            syncRules(next);
                          }}
                        />
                        <strong>{langCfg.id}</strong>
                      </label>
                      <input
                        className="input"
                        value={langCfg.extensions.join(', ')}
                        onChange={(e) => {
                          const exts = e.target.value
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean);
                          const next = { ...rules, languages: [...rules.languages] };
                          next.languages[idx] = { ...langCfg, extensions: exts };
                          syncRules(next);
                        }}
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <div className="section-label" style={{ marginBottom: 6 }}>
                  {t(lang, 'thresholds')}
                </div>
                <div className="metrics-grid">
                  {(
                    [
                      ['crowdedWarningFiles', 'Crowded Warning Files'],
                      ['deepNestingInfo', 'Deep Nesting Depth'],
                      ['staleInfoDays', 'Stale Days'],
                      ['undocumentedMinFiles', 'Undocumented Min Files'],
                      ['highCouplingFanIn', 'High Coupling Fan-In'],
                      ['highCouplingFanOut', 'High Coupling Fan-Out'],
                    ] as const
                  ).map(([key, label]) => (
                    <div key={key} className="field-group">
                      <label>{label}</label>
                      <input
                        type="number"
                        className="input"
                        value={rules.health[key]}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          syncRules({
                            ...rules,
                            health: { ...rules.health, [key]: Number.isFinite(val) ? val : 1 },
                          });
                        }}
                      />
                    </div>
                  ))}
                  <div className="field-group">
                    <label>{t(lang, 'maxFlowDepthLabel')}</label>
                    <input
                      type="number"
                      className="input"
                      value={rules.maxFlowDepth}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        syncRules({ ...rules, maxFlowDepth: Number.isFinite(val) ? val : 6 });
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {rules && tab === 'patterns' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <div className="section-label" style={{ marginBottom: 6 }}>
                  {t(lang, 'capabilitiesLabel')}
                </div>
                {rules.capabilities.map((cap, idx) => (
                  <div key={cap.tag} className="rules-card">
                    <div style={{ fontWeight: 600, fontSize: 12, marginBottom: 4 }}>
                      {cap.label} ({cap.tag})
                    </div>
                    <div className="field-group" style={{ marginBottom: 6 }}>
                      <label>{t(lang, 'importPatternsLabel')}</label>
                      <textarea
                        className="textarea"
                        rows={2}
                        value={cap.importPatterns.join('\n')}
                        onChange={(e) => {
                          const parts = e.target.value.split('\n').map((s) => s.trim()).filter(Boolean);
                          const next = { ...rules, capabilities: [...rules.capabilities] };
                          next.capabilities[idx] = { ...cap, importPatterns: parts };
                          syncRules(next);
                        }}
                      />
                    </div>
                    <div className="field-group">
                      <label>{t(lang, 'callPatternsLabel')}</label>
                      <textarea
                        className="textarea"
                        rows={2}
                        value={cap.callPatterns.join('\n')}
                        onChange={(e) => {
                          const parts = e.target.value.split('\n').map((s) => s.trim()).filter(Boolean);
                          const next = { ...rules, capabilities: [...rules.capabilities] };
                          next.capabilities[idx] = { ...cap, callPatterns: parts };
                          syncRules(next);
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>

              <div>
                <div className="section-label" style={{ marginBottom: 6 }}>
                  {t(lang, 'role')}
                </div>
                {rules.roles.map((r, idx) => (
                  <div key={r.role} className="rules-row" style={{ alignItems: 'flex-start', marginBottom: 6 }}>
                    <strong style={{ minWidth: 96, fontSize: 12, paddingTop: 6 }}>{r.role}</strong>
                    <textarea
                      className="textarea"
                      rows={2}
                      value={r.folderNamePatterns.join('\n')}
                      onChange={(e) => {
                        const parts = e.target.value.split('\n').map((s) => s.trim()).filter(Boolean);
                        const next = { ...rules, roles: [...rules.roles] };
                        next.roles[idx] = { ...r, folderNamePatterns: parts };
                        syncRules(next);
                      }}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'json' && (
            <textarea
              className="textarea"
              rows={18}
              style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' }}
              value={jsonText}
              onChange={(e) => setJsonText(e.target.value)}
            />
          )}
        </div>

        <div className="rules-footer">
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="btn" onClick={() => void handleReset()} disabled={saving}>
              {t(lang, 'rulesReset')}
            </button>
            {rootId && (
              <button
                type="button"
                className="btn"
                title={!allowRepoWrite ? t(lang, 'repoWriteDisabledHint') : undefined}
                onClick={() => void handleExport()}
                disabled={saving || !allowRepoWrite}
              >
                {t(lang, 'rulesExport')}
              </button>
            )}
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleSave()}
            disabled={saving}
          >
            {t(lang, 'rulesSave')}
          </button>
        </div>
      </div>
    </div>
  );
}
