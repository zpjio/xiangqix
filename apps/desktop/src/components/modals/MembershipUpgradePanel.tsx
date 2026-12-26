import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Crown,
  ExternalLink,
  Loader2,
  QrCode,
  Sparkles,
} from 'lucide-react';
import { openExternalUrl } from '../../appBridge';
import {
  cloudBillingCreateOrder,
  cloudBillingFetchQrcode,
  cloudBillingGetOrder,
  cloudBillingListSkus,
  cloudBillingMarkPaid,
  type CloudBillingChannel,
  type CloudBillingOrder,
  type CloudBillingSku,
  type CloudCatalogPlan,
} from '../../cloudBridge';

export interface MembershipUpgradePanelProps {
  currentPlanCode?: string;
  currentPlanName?: string;
  currentExpiresAt?: number | null;
  onBack: () => void;
  onPaidSuccess: () => Promise<void> | void;
}

function formatYuan(cents: number): string {
  const yuan = cents / 100;
  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2);
}

function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export const MembershipUpgradePanel: React.FC<MembershipUpgradePanelProps> = ({
  currentPlanCode,
  currentPlanName,
  currentExpiresAt,
  onBack,
  onPaidSuccess,
}) => {
  const isLifetimeMember =
    currentPlanCode === 'member_yearly' &&
    (currentExpiresAt === null || currentExpiresAt === undefined);
  const [skus, setSkus] = useState<CloudBillingSku[]>([]);
  const [catalogPlans, setCatalogPlans] = useState<CloudCatalogPlan[]>([]);
  const [loadingSkus, setLoadingSkus] = useState(true);
  const [selectedSku, setSelectedSku] = useState<string>('pro_yearly');
  const [channel, setChannel] = useState<CloudBillingChannel>('alipay');
  const [showCoupon, setShowCoupon] = useState(false);
  const [couponCode, setCouponCode] = useState('');
  const [creating, setCreating] = useState(false);
  const [order, setOrder] = useState<CloudBillingOrder | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [loadingQr, setLoadingQr] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [markingPaid, setMarkingPaid] = useState(false);
  const [markCooldown, setMarkCooldown] = useState(0);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoadingSkus(true);
    setError(null);
    cloudBillingListSkus()
      .then((res) => {
        if (!alive) return;
        setSkus(res.skus);
        if (Array.isArray(res.plans)) {
          setCatalogPlans(res.plans);
        }
        const rec = res.skus.find((s) => s.recommended) ?? res.skus[0];
        if (rec) setSelectedSku(rec.code);
      })
      .catch((err) => {
        if (!alive) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (alive) setLoadingSkus(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (markCooldown <= 0) return;
    const t = window.setTimeout(() => setMarkCooldown((v) => Math.max(0, v - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [markCooldown]);

  useEffect(() => {
    if (!order) {
      setSecondsLeft(0);
      return;
    }
    const tick = () => {
      setSecondsLeft(Math.max(0, Math.floor((order.expiresAt - Date.now()) / 1000)));
    };
    tick();
    const t = window.setInterval(tick, 1000);
    return () => window.clearInterval(t);
  }, [order?.orderId, order?.expiresAt]);

  useEffect(() => {
    if (!order) return;
    if (order.status !== 'pending' && order.status !== 'awaiting_approval') return;

    const timer = window.setInterval(async () => {
      try {
        const next = await cloudBillingGetOrder(order.orderId);
        setOrder(next);
        if (next.status === 'paid') {
          await onPaidSuccess();
        }
      } catch {
        // Ignore transient network hiccups while polling.
      }
    }, 3000);

    return () => window.clearInterval(timer);
  }, [order, onPaidSuccess]);

  const handleCreateOrder = async () => {
    if (!selectedSku || creating) return;
    setCreating(true);
    setError(null);
    setNotice(null);
    setQrDataUrl(null);
    try {
      const created = await cloudBillingCreateOrder(
        selectedSku,
        channel,
        couponCode.trim() || undefined,
      );
      setOrder(created);
      setLoadingQr(true);
      try {
        const dataUrl = await cloudBillingFetchQrcode(channel);
        setQrDataUrl(dataUrl);
      } catch (qrErr) {
        setError(
          qrErr instanceof Error
            ? `${qrErr.message}（可点击下方在浏览器打开收银台）`
            : '收款码加载失败，请点击下方在浏览器打开收银台',
        );
      } finally {
        setLoadingQr(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const handleCopyRemark = async () => {
    if (!order?.remarkCode) return;
    try {
      await navigator.clipboard.writeText(order.remarkCode);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      setNotice(`请手动复制付款口令：${order.remarkCode}`);
    }
  };

  const handleMarkPaid = async () => {
    if (!order || markingPaid || markCooldown > 0) return;
    setMarkingPaid(true);
    setError(null);
    try {
      const res = await cloudBillingMarkPaid(order.orderId);
      setNotice(res.message);
      setMarkCooldown(60);
      setOrder((prev) => (prev ? { ...prev, status: res.status } : prev));
      if (res.status === 'paid') {
        await onPaidSuccess();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setMarkingPaid(false);
    }
  };

  const showPlanSelector = !isLifetimeMember && !order;

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div className="flex-1 min-h-0 overflow-y-auto xq-scrollbar p-5 space-y-4">
        {error && (
          <div className="p-2.5 rounded-lg border border-red-500/30 bg-red-500/10 text-xs text-red-400">
            {error}
          </div>
        )}

        {isLifetimeMember ? (
          <div className="p-6 rounded-xl border border-[var(--xq-accent-jade)]/40 bg-[var(--xq-accent-jade)]/10 text-center space-y-3">
            <Crown className="w-10 h-10 text-[var(--xq-accent-gold)] mx-auto" />
            <div className="text-base font-semibold xq-text-primary">您已是早鸟终身版会员</div>
            <div className="text-xs xq-text-secondary leading-relaxed">
              永久享有全部象棋X Pro 权益（云同步棋谱、多设备登录、AI 教练深度讲棋、连线自动走棋与直播 AI 讲棋推流），无需重复购买。
            </div>
            <button
              type="button"
              onClick={onBack}
              className="px-4 py-1.5 rounded-md xq-btn-primary text-xs cursor-pointer"
            >
              返回账号概览
            </button>
          </div>
        ) : order?.status === 'paid' ? (
          <div className="p-6 rounded-xl border border-[var(--xq-accent-jade)]/40 bg-[var(--xq-accent-jade)]/10 text-center space-y-3">
            <CheckCircle2 className="w-10 h-10 text-[var(--xq-accent-jade)] mx-auto" />
            <div className="text-base font-semibold xq-text-primary">象棋X Pro 已生效</div>
            <div className="text-xs xq-text-secondary">
              已为您开通「{order.skuName}」，桌面端与移动端权益已自动同步，续费时长自动顺延叠加。
            </div>
            <button
              type="button"
              onClick={onBack}
              className="px-4 py-1.5 rounded-md xq-btn-primary text-xs cursor-pointer"
            >
              返回查看最新权益
            </button>
          </div>
        ) : order?.status === 'expired' || order?.status === 'rejected' ? (
          <div className="p-6 rounded-xl border border-amber-500/35 bg-amber-500/10 text-center space-y-3">
            <div className="text-sm font-semibold xq-text-primary">
              {order.status === 'rejected' ? '订单核销未通过（已驳回）' : '订单已超时关闭'}
            </div>
            <div className="text-xs xq-text-secondary leading-relaxed">
              {order.status === 'rejected'
                ? '如您已完成转账，请联系客服核对 6 位口令或重新发起订单。'
                : '收款单有效期已过，请重新生成收款码与新的 6 位口令。'}
            </div>
            <button
              type="button"
              onClick={() => {
                setOrder(null);
                setQrDataUrl(null);
                setNotice(null);
                setError(null);
              }}
              className="px-4 py-1.5 rounded-md xq-btn-primary text-xs cursor-pointer"
            >
              重新选择套餐并下单
            </button>
          </div>
        ) : order ? (
          <div className="p-4 rounded-xl border xq-border xq-elevated space-y-4">
            <div className="flex items-center justify-between gap-2 pb-2.5 border-b xq-border">
              <div>
                <div className="text-sm font-semibold xq-text-primary">
                  {order.skuName} ·{' '}
                  <span className="text-[var(--xq-accent-gold)]">¥{order.amountYuan}</span>
                </div>
                <div className="text-xs xq-text-muted mt-0.5">
                  订单号：{order.outTradeNo} · 渠道：
                  {order.channel === 'alipay' ? '支付宝' : '微信支付'}
                  {secondsLeft > 0 ? ` · 剩余 ${formatCountdown(secondsLeft)}` : ''}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setOrder(null);
                  setQrDataUrl(null);
                  setNotice(null);
                  setError(null);
                }}
                className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs cursor-pointer"
              >
                更换套餐/渠道
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
              <div className="flex flex-col items-center justify-center p-3 rounded-xl bg-white">
                {loadingQr ? (
                  <div className="w-44 h-44 flex items-center justify-center text-xs text-neutral-500">
                    <Loader2 className="w-5 h-5 animate-spin mr-1.5" />
                    正在加载收款码…
                  </div>
                ) : qrDataUrl ? (
                  <img
                    src={qrDataUrl}
                    alt={order.channel === 'alipay' ? '支付宝收款码' : '微信收款码'}
                    className="w-44 h-44 object-contain"
                  />
                ) : (
                  <div className="w-44 h-44 flex flex-col items-center justify-center text-xs text-neutral-500 gap-2 text-center px-2">
                    <QrCode className="w-8 h-8 opacity-40" />
                    <span>收款码未加载，请使用下方浏览器收银台</span>
                  </div>
                )}
                <div className="mt-1.5 text-xs text-neutral-600 font-medium">
                  请使用{order.channel === 'alipay' ? '支付宝' : '微信'}扫码支付 ¥{order.amountYuan}
                </div>
              </div>

              <div className="space-y-3">
                <div className="p-3 rounded-lg border xq-border bg-black/15 space-y-1.5">
                  <div className="text-xs xq-text-muted">转账时请务必备注以下 6 位口令：</div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xl font-bold tracking-widest text-[var(--xq-accent-gold)]">
                      {order.remarkCode || '------'}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyRemark()}
                      className="px-2.5 py-1 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
                    >
                      {copiedCode ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
                          <span>已复制</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>复制口令</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                <ol className="text-xs xq-text-secondary space-y-1 list-decimal list-inside leading-relaxed">
                  <li>手机扫码按原价转账 ¥{order.amountYuan}</li>
                  <li>转账备注填写上方 6 位数字口令</li>
                  <li>点击下方「我已支付」，核销后本页自动生效</li>
                </ol>

                <button
                  type="button"
                  disabled={markingPaid || markCooldown > 0}
                  onClick={() => void handleMarkPaid()}
                  className="w-full py-2 rounded-lg xq-btn-primary text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  {markingPaid ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>正在通知核销…</span>
                    </>
                  ) : markCooldown > 0 ? (
                    <span>已通知核销，等待确认中（{markCooldown}s）</span>
                  ) : (
                    <span>我已支付，通知站长核销</span>
                  )}
                </button>

                {notice && (
                  <div className="text-xs text-[var(--xq-accent-jade)] leading-relaxed">
                    {notice}
                  </div>
                )}

                {order.status === 'awaiting_approval' && (
                  <div className="text-xs xq-text-muted flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>正在自动检测核销状态，确认后 3 秒内自动解锁…</span>
                  </div>
                )}

                {order.cashierUrl && (
                  <button
                    type="button"
                    onClick={() =>
                      void openExternalUrl(order.cashierUrl!).catch((err) => {
                        console.warn('[MembershipUpgradePanel] openExternalUrl failed:', err);
                      })
                    }
                    className="text-xs xq-text-muted hover:xq-text-primary flex items-center gap-1 cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>二维码异常？在浏览器中打开收银台</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="p-3.5 rounded-xl border xq-border xq-elevated text-xs xq-text-secondary leading-relaxed space-y-1.5">
              <div className="font-medium xq-text-primary flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                <span>象棋X Pro 会员权益（当前：{currentPlanName || currentPlanCode || '免费账号'}）</span>
              </div>
              <div className="xq-text-muted">
                本地功能永久免费；Pro 按需开通，无自动续费扣款，月/季卡升级年卡时剩余天数自动折算顺延。
              </div>
              {(() => {
                const proPlan = catalogPlans.find((p) => p.code === 'member')?.features;
                const yearlyPlan = catalogPlans.find((p) => p.code === 'member_yearly')?.features;
                const formatRange = (a: number, b: number) => {
                  const lo = Math.min(a, b);
                  const hi = Math.max(a, b);
                  return lo === hi
                    ? lo.toLocaleString()
                    : `${lo.toLocaleString()}–${hi.toLocaleString()}`;
                };
                const gamesPro = proPlan?.maxSyncedGames ?? 5000;
                const gamesYearly = yearlyPlan?.maxSyncedGames ?? gamesPro;
                const devicesPro = proPlan?.maxDevices ?? 5;
                const devicesYearly = yearlyPlan?.maxDevices ?? devicesPro;
                const snapPro = proPlan?.snapshotDays ?? 30;
                const snapYearly = yearlyPlan?.snapshotDays ?? snapPro;
                const visionPro = proPlan?.visionDaily ?? 100;
                const visionYearly = yearlyPlan?.visionDaily ?? visionPro;
                const aiProDaily = proPlan?.aiCoachDaily ?? 15;
                const aiYearlyDaily = yearlyPlan?.aiCoachDaily ?? 30;

                const proAutoPlay = Boolean(proPlan?.linkAutoPlay);
                const yearlyAutoPlay = yearlyPlan ? Boolean(yearlyPlan.linkAutoPlay) : true;
                const proLive = Boolean(proPlan?.liveBroadcast);
                const yearlyLive = yearlyPlan ? Boolean(yearlyPlan.liveBroadcast) : true;

                const proDesktopFeatures: string[] = [];
                const yearlyOnlyFeatures: string[] = [];
                if (proAutoPlay) {
                  proDesktopFeatures.push('连线「自动走棋」');
                } else if (yearlyAutoPlay) {
                  yearlyOnlyFeatures.push('连线「自动走棋」');
                }
                if (proLive) {
                  proDesktopFeatures.push('「直播 AI 讲棋推流」');
                } else if (yearlyLive) {
                  yearlyOnlyFeatures.push('「直播 AI 讲棋推流」');
                }

                const hasSyncReview =
                  Boolean(proPlan?.syncReview ?? true) || Boolean(yearlyPlan?.syncReview);
                const hasProBook =
                  (proPlan?.cloudBookChannel ?? 'pro') === 'pro' ||
                  yearlyPlan?.cloudBookChannel === 'pro';
                const aiSummaryParts: string[] = [];
                if (Math.max(aiProDaily, aiYearlyDaily) > 0) {
                  aiSummaryParts.push(
                    `官方云端免配置 AI 教练（每日 ${formatRange(aiProDaily, aiYearlyDaily)} 次，自配 Key / 本地模型登录免费不限次）`,
                  );
                }
                aiSummaryParts.push('双引擎对照 · 摄像头俯拍观棋 · 手机/小程序免积分');
                if (hasSyncReview) aiSummaryParts.push('复盘报告双端同步');
                if (hasProBook) aiSummaryParts.push('Pro 专业谱库');
                if (Math.max(visionPro, visionYearly) > 0) {
                  aiSummaryParts.push(`每日 ${formatRange(visionPro, visionYearly)} 次移动端 AI 拍照识谱`);
                }

                return (
                  <ul className="space-y-1 pt-0.5 list-disc pl-4">
                    <li>
                      <strong className="xq-text-primary">{formatRange(gamesPro, gamesYearly)} 局</strong>云同步棋谱 +{' '}
                      <strong className="xq-text-primary">{formatRange(devicesPro, devicesYearly)} 台设备</strong>同时登录
                      {Math.max(snapPro, snapYearly) > 0
                        ? ` + ${formatRange(snapPro, snapYearly)} 天云端快照`
                        : ''}
                    </li>
                    {aiSummaryParts.length > 0 && <li>{aiSummaryParts.join(' + ')}</li>}
                    {proDesktopFeatures.length > 0 && (
                      <li className="text-[var(--xq-accent-gold)]">
                        <strong>Pro 全档位包含</strong>：解锁桌面版{proDesktopFeatures.join('与')}
                      </li>
                    )}
                    {yearlyOnlyFeatures.length > 0 && (
                      <li className="text-[var(--xq-accent-gold)]">
                        <strong>年卡 / 早鸟终身版专属</strong>：解锁桌面版{yearlyOnlyFeatures.join('与')}
                      </li>
                    )}
                  </ul>
                );
              })()}
            </div>

            {loadingSkus ? (
              <div className="py-8 text-center text-xs xq-text-muted flex items-center justify-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>正在加载会员方案…</span>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {skus.map((sku) => {
                  const active = selectedSku === sku.code;
                  return (
                    <button
                      key={sku.code}
                      type="button"
                      onClick={() => setSelectedSku(sku.code)}
                      className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer relative ${
                        active
                          ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/10'
                          : 'xq-border xq-elevated hover:border-[var(--xq-accent-gold)]/50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold xq-text-primary">{sku.name}</span>
                        {sku.badge && (
                          <span className="px-1.5 py-0.5 rounded text-[11px] font-medium bg-[var(--xq-accent-gold)]/20 text-[var(--xq-accent-gold)]">
                            {sku.badge}
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 flex items-baseline gap-1.5">
                        <span className="text-xl font-bold text-[var(--xq-accent-gold)]">
                          ¥{formatYuan(sku.priceCents)}
                        </span>
                        {sku.originalPriceCents && sku.originalPriceCents > sku.priceCents && (
                          <span className="text-xs line-through xq-text-muted">
                            ¥{formatYuan(sku.originalPriceCents)}
                          </span>
                        )}
                        <span className="text-xs xq-text-muted ml-auto">
                          {sku.durationDays ? `${sku.durationDays} 天` : '永久有效'}
                        </span>
                      </div>
                      <div className="mt-1.5 text-xs xq-text-muted leading-snug">
                        {sku.description}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            <div>
              {!showCoupon ? (
                <button
                  type="button"
                  onClick={() => setShowCoupon(true)}
                  className="text-xs xq-text-muted hover:xq-text-primary underline underline-offset-2 cursor-pointer"
                >
                  有优惠码 / 主播口令？点击填写
                </button>
              ) : (
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={couponCode}
                    onChange={(e) => setCouponCode(e.target.value)}
                    placeholder="输入优惠码 / 主播口令（可选）"
                    className="flex-1 px-2.5 py-1.5 rounded-lg border xq-border bg-transparent text-xs xq-text-primary outline-none"
                  />
                  {couponCode && (
                    <button
                      type="button"
                      onClick={() => setCouponCode('')}
                      className="text-xs xq-text-muted hover:xq-text-primary cursor-pointer"
                    >
                      清除
                    </button>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {showPlanSelector && (
        <footer className="shrink-0 px-5 py-3 border-t xq-border xq-elevated flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs">
            <span className="xq-text-muted">支付方式：</span>
            <button
              type="button"
              onClick={() => setChannel('alipay')}
              className={`px-3 py-1.5 rounded-lg border text-xs cursor-pointer ${
                channel === 'alipay' ? 'xq-btn-option-active' : 'xq-btn-option'
              }`}
            >
              支付宝
            </button>
            <button
              type="button"
              onClick={() => setChannel('wechat')}
              className={`px-3 py-1.5 rounded-lg border text-xs cursor-pointer ${
                channel === 'wechat' ? 'xq-btn-option-active' : 'xq-btn-option'
              }`}
            >
              微信支付
            </button>
          </div>

          <button
            type="button"
            disabled={loadingSkus || creating || !selectedSku}
            onClick={() => void handleCreateOrder()}
            className="px-4 py-2 rounded-lg xq-btn-primary text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {creating ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>正在生成收款码…</span>
              </>
            ) : (
              <>
                <QrCode className="w-3.5 h-3.5" />
                <span>立即扫码开通 / 续费</span>
              </>
            )}
          </button>
        </footer>
      )}
    </div>
  );
};
