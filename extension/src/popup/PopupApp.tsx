/**
 * @file Toolbar UI and synchronization of detection pushes with polling.
 */

import { Skeleton, useMantineColorScheme } from '@mantine/core';
import { observer } from 'mobx-react-lite';
import {

    useEffect,
    useMemo,
    useRef,
    useState,
    type ReactElement,
} from 'react';

import {
    POPUP_PLAYBACK_POLL_MS,
    POPUP_STATE_FAILURE_RETRY_MS,
} from '@/popup/constants';
import { requestContentScriptReattachWithTimeout } from '@/popup/content-script-reattach-request';
import { DetectionRefreshGuard } from '@/popup/detection-refresh-guard';
import { requestDetectionStatusWithTimeout } from '@/popup/detection-status-request';
import {
    DETECTION_REFRESH_OUTCOME,
    DETECTION_PUSH_ACTION,
    DETECTION_TRANSPORT_STATUS,
    INITIAL_DETECTION_TRANSPORT_STATE,
    applyDetectionTransportFailure,
    applyDetectionTransportSuccess,
    getDetectionRefreshDelay,
    getDetectionPushAction,
    isDetectionReadCurrent,
    isDetectionTransportKnown,
    type DetectionTransportState,
} from '@/popup/detection-transport-state';
import { PopupTabActions } from '@/popup/popup-tab-actions';
import {
    POPUP_ACTION,
    POPUP_STATE,
    buildPopupViewModel,
    type PopupAction,
    type PopupViewModel,
} from '@/popup/popup-view-model';
import { PreferencesStore } from '@/popup/preferences-store';
import { PromoTimeline } from '@/popup/PromoTimeline';
import browser from '@/shared/browser';
import { OPTIONS_SECTION } from '@/shared/constants';
import { getErrorMessage } from '@/shared/error';
import { translator } from '@/shared/i18n/translator';
import {
    TOPSKIP_MESSAGE,
    pickMessage,
    type GetDetectionStatusResponse,
    type PlaybackPositionResponse,
} from '@/shared/messages';
import { toMantineColorScheme } from '@/shared/theme';

/**
 * Toolbar icon reused as the popup brand mark.
 */
const BRAND_ICON_PATH = 'icons/icon128.png';

/**
 * Rendered brand mark size in CSS pixels.
 */
const BRAND_ICON_SIZE_PX = 18;

/**
 * Type guard for successful GET_DETECTION_STATUS responses. The debug-logging
 * flag is mandatory so the popup indicator never renders from a default.
 *
 * @param res - Untyped runtime response
 *
 * @returns Whether the payload is a successful detection status response
 */
export function isGetDetectionOk(
    res: unknown,
): res is Extract<GetDetectionStatusResponse, { ok: true }> {
    if (typeof res !== 'object' || res === null) {
        return false;
    }
    const tabId: unknown = Reflect.get(res, 'tabId');
    return (
        Reflect.get(res, 'ok') === true
        && (tabId === null || typeof tabId === 'number')
        && 'state' in res
        && typeof Reflect.get(res, 'debugLoggingEnabled') === 'boolean'
    );
}

/**
 * Runs the side effect behind one status action.
 *
 * @param action - Action the user picked.
 * @param tabId - Active tab, when the background reported one.
 * @param onRetryDeclined - Reconcile the popup with a route that has gone idle.
 *
 * @returns Promise resolved once the action was requested.
 */
async function runPopupAction(
    action: PopupAction,
    tabId: number | null,
    onRetryDeclined: () => void,
): Promise<void> {
    switch (action.kind) {
        case POPUP_ACTION.Reload:
            if (tabId !== null) {
                await PopupTabActions.reloadTab(tabId);
            }
            return;
        case POPUP_ACTION.Retry:
            if (tabId !== null) {
                const restarted = await PopupTabActions.retryAnalysis(tabId);
                if (restarted === false) {
                    onRetryDeclined();
                }
            }
            return;
        case POPUP_ACTION.Settings:
            await PopupTabActions.openOptions(OPTIONS_SECTION.Analysis);
            return;
        case POPUP_ACTION.Report:
            await browser.runtime.sendMessage({
                type: TOPSKIP_MESSAGE.OPEN_SERVER_ANALYSIS_ISSUE,
            });
            break;
        default:
            break;
    }
}

/**
 * Status lines, sponsor segment list and actions for one popup screen.
 *
 * @param props - Resolved view model plus action wiring.
 * @param props.view - Resolved copy, timeline and available actions.
 * @param props.saveError - Failure from saving the enabled preference, if any.
 * @param props.actionPending - Blocks duplicate actions until the request settles.
 * @param props.onAction - Dispatches a selected status action.
 *
 * @returns Popup body content.
 */
function PopupStatus(props: {
    view: PopupViewModel;
    saveError: string | null;
    actionPending: boolean;
    onAction(action: PopupAction): void;
}): ReactElement {
    const { view } = props;
    const loading = view.state === POPUP_STATE.Loading;
    const hasStatusRow = view.note !== null
        || view.staleNote !== null
        || props.saveError !== null
        || view.actions.length > 0;

    return (
        <section data-testid="popup-promo-blocks" className="ts-body">
            {loading ? (
                <div
                    data-testid="popup-detection-loading"
                    className="ts-loading"
                    role="status"
                    aria-busy="true"
                >
                    <span className="ts-visually-hidden">{view.headline}</span>
                    <Skeleton height={16} width="70%" radius="xl" mt={14} />
                    <Skeleton height={12} width="90%" radius="xl" mt={8} />
                    <Skeleton height={8} radius="xl" mt={16} />
                </div>
            ) : (
                <div role="status" aria-live="polite" className="ts-status">
                    <h1 className="ts-headline">{view.headline}</h1>
                    <p className="ts-sub">{view.sub}</p>
                </div>
            )}
            {view.track === null ? null : <PromoTimeline track={view.track} />}
            {view.segments.length > 0 ? (
                <ul
                    className="ts-chapters ts-chapters-scroll"
                    data-testid="popup-segment-list"
                >
                    {view.segments.map((segment) => (
                        <li key={segment.key} className="ts-chapter">
                            <span className="ts-dot" aria-hidden="true" />
                            <span className="ts-chapter-text">
                                <span className="ts-chapter-title">
                                    {segment.title}
                                </span>
                                <span className="ts-chapter-time">
                                    {segment.rangeLabel}
                                </span>
                            </span>
                            <span className="ts-chapter-dur">
                                {segment.durationLabel}
                            </span>
                        </li>
                    ))}
                </ul>
            ) : null}
            {hasStatusRow ? (
                <div className="ts-status-row">
                    {props.saveError === null ? null : (
                        <p className="ts-error" role="alert">
                            {props.saveError}
                        </p>
                    )}
                    {view.note === null ? null : <p>{view.note}</p>}
                    {view.staleNote === null ? null : (
                        <p className="ts-stale">{view.staleNote}</p>
                    )}
                    {view.actions.length > 0 ? (
                        <div className="ts-actions">
                            {view.actions.map((action) => (
                                <button
                                    key={action.kind}
                                    type="button"
                                    className="ts-action"
                                    data-testid={`popup-action-${action.kind}`}
                                    disabled={props.actionPending}
                                    onClick={() => {
                                        props.onAction(action);
                                    }}
                                >
                                    {action.label}
                                </button>
                            ))}
                        </div>
                    ) : null}
                </div>
            ) : null}
        </section>
    );
}

export const PopupApp = observer(() => {
    const store = useMemo(() => new PreferencesStore(), []);
    const { setColorScheme } = useMantineColorScheme();
    const [prefsError, setPrefsError] = useState<string | null>(null);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [savingEnabled, setSavingEnabled] = useState(false);
    const [actionPending, setActionPending] = useState(false);
    const [detectionTransport, setDetectionTransport] = useState<DetectionTransportState>(
        INITIAL_DETECTION_TRANSPORT_STATE,
    );
    const [playback, setPlayback] = useState<{
        tabId: number;
        position: PlaybackPositionResponse;
    } | null>(null);
    const [playbackRevision, setPlaybackRevision] = useState(0);
    const refreshDetectionRef = useRef<(() => void) | null>(null);
    // Last switch state read from the background; left untouched on failed
    // reads so a stale popup keeps the last known value.
    const [debugLoggingEnabled, setDebugLoggingEnabled] = useState<
        boolean | null
    >(null);

    useEffect(() => {
        setColorScheme(toMantineColorScheme(store.theme));
    }, [setColorScheme, store.theme]);

    useEffect(() => {
        let cancelled = false;
        let retryTimerId: number | null = null;
        const loadPrefs = async (): Promise<void> => {
            try {
                await store.load();
                if (cancelled) {
                    return;
                }
                setPrefsError(null);
            } catch (e) {
                if (cancelled) {
                    return;
                }
                setPrefsError(getErrorMessage(e));
                retryTimerId = window.setTimeout(() => {
                    retryTimerId = null;
                    void loadPrefs();
                }, POPUP_STATE_FAILURE_RETRY_MS);
            }
        };

        void loadPrefs();
        store.connectPort();
        return () => {
            cancelled = true;
            if (retryTimerId !== null) {
                window.clearTimeout(retryTimerId);
            }
            store.disconnectPort();
        };
    }, [store]);

    useEffect(() => {
        // Opening the popup is the user gesture that grants `activeTab`, so
        // this is the moment to re-attach the watch bundles into a tab that an
        // install/update/reload orphaned. The background decides whether the
        // tab needs it; a resulting detection change reaches this popup through
        // the PROMO_DETECTION_UPDATED push, so the reply is not consumed here.
        void requestContentScriptReattachWithTimeout().catch(() => undefined);
    }, []);

    useEffect(() => {
        let cancelled = false;
        let refreshTimerId: number | null = null;
        let pushRevision = 0;
        let activeTabId: number | null | undefined;
        const detectionRefreshGuard = new DetectionRefreshGuard();

        const clearRefreshTimer = (): void => {
            if (refreshTimerId !== null) {
                window.clearTimeout(refreshTimerId);
                refreshTimerId = null;
            }
        };

        // Timers and queued follow-ups can both start another refresh.
        let runDetectionRefresh: () => Promise<void>;
        let refreshDetection: () => void;

        const scheduleRefresh = (delayMs: number): void => {
            clearRefreshTimer();
            refreshTimerId = window.setTimeout(() => {
                refreshTimerId = null;
                refreshDetection();
            }, delayMs);
        };

        const handleRefreshCompletion = (
            startedPushRevision: number,
            applyCompletion: () => void,
        ): void => {
            const completion = detectionRefreshGuard.completeRefresh();
            if (cancelled) {
                return;
            }
            if (
                completion.applyCompletion
                && isDetectionReadCurrent(startedPushRevision, pushRevision)
            ) {
                applyCompletion();
            }
            if (completion.runFollowUp) {
                void runDetectionRefresh();
            }
        };

        runDetectionRefresh = async (): Promise<void> => {
            const startedPushRevision = pushRevision;
            try {
                const res = await requestDetectionStatusWithTimeout();
                handleRefreshCompletion(startedPushRevision, () => {
                    if (!isGetDetectionOk(res)) {
                        setDetectionTransport((current) => applyDetectionTransportFailure(
                            current,
                            'Detection status response was invalid.',
                        ));
                        scheduleRefresh(
                            getDetectionRefreshDelay(
                                DETECTION_REFRESH_OUTCOME.Failure,
                            ),
                        );
                        return;
                    }
                    activeTabId = res.tabId;
                    setDebugLoggingEnabled(res.debugLoggingEnabled);
                    setDetectionTransport((current) => applyDetectionTransportSuccess(
                        current,
                        res.tabId,
                        res.state,
                    ));
                    scheduleRefresh(
                        getDetectionRefreshDelay(
                            DETECTION_REFRESH_OUTCOME.Healthy,
                        ),
                    );
                });
            } catch (e) {
                handleRefreshCompletion(startedPushRevision, () => {
                    setDetectionTransport((current) => applyDetectionTransportFailure(
                        current,
                        getErrorMessage(e),
                    ));
                    scheduleRefresh(
                        getDetectionRefreshDelay(
                            DETECTION_REFRESH_OUTCOME.Failure,
                        ),
                    );
                });
            }
        };

        refreshDetection = (): void => {
            if (!detectionRefreshGuard.requestRefresh()) {
                return;
            }
            void runDetectionRefresh();
        };

        const onRuntimeMessage = (message: unknown): void => {
            const pushed = pickMessage(
                TOPSKIP_MESSAGE.PROMO_DETECTION_UPDATED,
                message,
            );
            if (pushed === undefined) {
                return;
            }
            const action = getDetectionPushAction(
                activeTabId,
                pushed.tabId,
            );
            if (action === DETECTION_PUSH_ACTION.Reconcile) {
                clearRefreshTimer();
                refreshDetection();
                return;
            }
            if (action === DETECTION_PUSH_ACTION.Ignore) {
                return;
            }
            pushRevision += 1;
            setDetectionTransport((current) => applyDetectionTransportSuccess(
                current,
                pushed.tabId,
                pushed.payload,
            ));
            scheduleRefresh(
                getDetectionRefreshDelay(DETECTION_REFRESH_OUTCOME.Healthy),
            );
        };
        browser.runtime.onMessage.addListener(onRuntimeMessage);
        refreshDetectionRef.current = refreshDetection;
        refreshDetection();
        return () => {
            cancelled = true;
            clearRefreshTimer();
            refreshDetectionRef.current = null;
            browser.runtime.onMessage.removeListener(onRuntimeMessage);
        };
    }, []);

    const activeTabId = detectionTransport.activeTabId ?? null;

    useEffect(() => {
        if (activeTabId === null) {
            return undefined;
        }
        // Polling keeps the playhead on seeks and SPA video changes; the read
        // never binds or controls the player.
        let cancelled = false;
        let timerId: number | null = null;
        const poll = async (): Promise<void> => {
            const position = await PopupTabActions.readPlaybackPosition(
                activeTabId,
            );
            if (cancelled) {
                return;
            }
            setPlayback(position === null ? null : { tabId: activeTabId, position });
            timerId = window.setTimeout(() => {
                void poll();
            }, POPUP_PLAYBACK_POLL_MS);
        };
        void poll();
        return () => {
            cancelled = true;
            if (timerId !== null) {
                window.clearTimeout(timerId);
            }
        };
    }, [activeTabId, playbackRevision]);

    const view = buildPopupViewModel({
        prefsLoaded: store.loaded,
        detectionLoaded:
            detectionTransport.status !== DETECTION_TRANSPORT_STATUS.Loading,
        enabled: store.enabled,
        analysisMode: store.analysisMode,
        detectionState: detectionTransport.snapshot,
        prefsError,
        detectionError:
            detectionTransport.status === DETECTION_TRANSPORT_STATUS.Unavailable
                ? detectionTransport.error
                : null,
        detectionStale:
            detectionTransport.status === DETECTION_TRANSPORT_STATUS.Stale,
        providerId: store.providerId,
        providerDisplayName: store.providerDisplayName,
        modelDisplayName: store.modelDisplayName,
        chromeModelAvailability: store.chromeModelAvailability,
        activeConnection: store.activeConnection,
        debugLoggingEnabled: isDetectionTransportKnown(detectionTransport)
            ? debugLoggingEnabled
            : null,
        playback: playback?.tabId === activeTabId ? playback.position : null,
    });

    const onToggleEnabled = (): void => {
        setSaveError(null);
        setSavingEnabled(true);
        store
            .setEnabled(!store.enabled)
            .catch(() => {
                setSaveError(
                    translator.getMessage('popup_auto_skip_save_error'),
                );
            })
            .finally(() => {
                setSavingEnabled(false);
            });
    };

    const onAction = (action: PopupAction): void => {
        setActionPending(true);
        runPopupAction(action, activeTabId, () => {
            // Retire an in-flight read from before the route declined the retry.
            setPlayback(null);
            setPlaybackRevision((revision) => revision + 1);
            refreshDetectionRef.current?.();
        })
            .catch(() => undefined)
            .finally(() => {
                setActionPending(false);
            });
    };

    return (
        <main
            className="ts-popup"
            data-testid="popup-shell"
            data-state={view.state}
        >
            <header className="ts-top" data-testid="popup-current-video">
                <span className="ts-brand">
                    <img
                        className="ts-brand-mark"
                        src={BRAND_ICON_PATH}
                        width={BRAND_ICON_SIZE_PX}
                        height={BRAND_ICON_SIZE_PX}
                        alt=""
                    />
                    <span>{translator.getMessage('popup_heading')}</span>
                </span>
                <span className="ts-auto" data-testid="popup-auto-skip">
                    <button
                        type="button"
                        role="switch"
                        className="ts-switch"
                        aria-checked={store.enabled}
                        aria-label={translator.getMessage(
                            'popup_enable_auto_skip_aria',
                        )}
                        disabled={!store.loaded || savingEnabled}
                        onClick={onToggleEnabled}
                    >
                        <span className="ts-switch-track" aria-hidden="true" />
                    </button>
                </span>
            </header>
            <PopupStatus
                view={view}
                saveError={saveError}
                actionPending={actionPending}
                onAction={onAction}
            />
            <footer className="ts-foot" data-testid="popup-footer">
                <button
                    type="button"
                    className="ts-foot-link"
                    title={view.routeTitle}
                    data-testid="popup-route-link"
                    onClick={() => {
                        void PopupTabActions.openOptions(
                            OPTIONS_SECTION.Analysis,
                        );
                    }}
                >
                    {view.routeLabel}
                </button>
                <button
                    type="button"
                    className="ts-foot-link"
                    data-testid={
                        view.debugLoggingLabel === null
                            ? 'popup-log-link'
                            : 'popup-debug-logging-indicator'
                    }
                    aria-label={view.debugLoggingLabel ?? undefined}
                    title={view.debugLoggingLabel ?? undefined}
                    onClick={() => {
                        void PopupTabActions.openOptions(
                            OPTIONS_SECTION.Diagnostics,
                        );
                    }}
                >
                    {view.debugLoggingLabel === null ? null : (
                        <span className="ts-log-dot" aria-hidden="true" />
                    )}
                    {translator.getMessage('popup_footer_log')}
                </button>
                <button
                    type="button"
                    className="ts-foot-link"
                    data-testid="popup-settings-link"
                    onClick={() => {
                        void PopupTabActions.openOptions();
                    }}
                >
                    {translator.getMessage('popup_settings_link')}
                </button>
            </footer>
        </main>
    );
});
