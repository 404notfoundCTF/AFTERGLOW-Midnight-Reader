import React, { useEffect, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, RotateCcw, Upload, X } from 'lucide-react';
import type {
  BookFormat,
  PageTurnEffect,
  PageTurnSpeed,
  PaperTextureLevel,
  ReaderAnimationSettings,
  ReaderStyleConfig,
  ShadowLevel,
  SlideDirectionPref,
  TransitionEasing,
  TransitionLevel,
} from '../../types';
import {
  DEFAULT_READER_STYLE,
  READER_THEMES,
  computeContrastRatio,
  deriveStageFromSurface,
  normalizeHexColor,
} from '../../utils/readerTheme';
import { resolveDurationMs } from '../../utils/pageTurnSettings';
import { api } from '../../services/api';
import { useArchiveStore } from '../../stores/archiveStore';
import { PageTransitionPreview } from './transitions/PageTransitionPreview';
import type { ReadingLayoutMode } from './transitions/types';

interface ReaderStylePanelProps {
  open: boolean;
  onClose: () => void;
  bookId: string;
  format: BookFormat;
  style: ReaderStyleConfig;
  onChange: (next: ReaderStyleConfig) => void;
  animationSettings: ReaderAnimationSettings;
  onChangeAnimation: (next: ReaderAnimationSettings) => void;
  onResetAnimation: () => void;
  layoutMode: ReadingLayoutMode;
  palette: { bg: string; surface: string; text: string; accent: string; border: string };
  onSaveScope: (scope: 'book' | 'global') => Promise<void>;
  onReset: () => Promise<void>;
}

const EFFECT_OPTIONS: Array<{ id: PageTurnEffect; label: string; badge?: string }> = [
  { id: 'paragraph', label: '段落接续' },
  { id: 'none', label: '无动画' },
  { id: 'smooth-slide', label: '经典平滑切换', badge: '优化版' },
  { id: 'cover', label: '覆盖' },
  { id: 'page-flip', label: '纸页翻动' },
  { id: 'fade', label: '渐隐' },
];

const SPEED_OPTIONS: Array<{ id: PageTurnSpeed; label: string; hint: string }> = [
  { id: 'slow', label: '舒缓', hint: '900-1020ms' },
  { id: 'normal', label: '标准', hint: '650-760ms' },
  { id: 'fast', label: '利落', hint: '400-480ms' },
];

export const ReaderStylePanel: React.FC<ReaderStylePanelProps> = ({
  open,
  onClose,
  format,
  style,
  onChange,
  animationSettings,
  onChangeAnimation,
  onResetAnimation,
  layoutMode,
  palette,
  onSaveScope,
  onReset,
}) => {
  const { notify } = useArchiveStore();
  const [customFonts, setCustomFonts] = useState<Array<{ name: string; family: string; url: string }>>([]);
  const [advancedAnimOpen, setAdvancedAnimOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    api.listFonts().then(setCustomFonts).catch(() => setCustomFonts([]));
  }, [open]);

  if (!open) return null;

  const isComic = format === 'cbz' || format === 'cbr';
  const isPdf = format === 'pdf';
  const isFixedVisualFormat = isComic || isPdf;
  const setField = <K extends keyof ReaderStyleConfig>(key: K, val: ReaderStyleConfig[K]) => {
    onChange({ ...style, [key]: val });
  };
  const setAnimField = <K extends keyof ReaderAnimationSettings>(key: K, val: ReaderAnimationSettings[K]) => {
    onChangeAnimation({ ...animationSettings, [key]: val });
  };
  const resolvedMs = resolveDurationMs(animationSettings);

  const handleUploadFont = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const uploaded = await api.uploadFont(f);
      const face = new FontFace(uploaded.family, `url(${uploaded.url})`);
      await face.load();
      document.fonts.add(face);
      setCustomFonts((prev) => [...prev.filter((x) => x.name !== uploaded.name), uploaded]);
      setField('fontFamily', uploaded.family);
      notify('success', `字体 ${uploaded.family} 已安装并应用`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '字体上传失败');
    }
  };

  const modeOptions: Array<{ id: ReaderStyleConfig['mode']; label: string }> = isComic
    ? [
        { id: 'comic-single', label: '漫画单页' },
        { id: 'comic-dual', label: '漫画双页' },
        { id: 'scroll', label: '垂直长图' },
      ]
    : isPdf
      ? [
          { id: 'single', label: '单栏分页' },
          { id: 'dual', label: '双栏对开' },
          { id: 'scroll', label: '连续滚动' },
        ]
      : [
          { id: 'single', label: '单栏分页' },
          { id: 'dual', label: '双栏对开' },
          { id: 'scroll', label: '连续滚动' },
          { id: 'vertical', label: '竖排阅读' },
        ];

  return (
    <aside
      className="fixed right-0 bottom-0 w-full sm:w-88 z-40 bg-[#141314] border-l border-[var(--gold-primary)]/35 flex flex-col shadow-2xl"
      style={{ top: 'calc(3.5rem + var(--ma-fs-top, 0px))' }}
    >
      <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between">
        <span className="text-sm font-medium text-[var(--text-primary)]">排版与阅读样式</span>
        <button type="button" onClick={onClose} className="p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5 text-xs">
        {/* Reading Mode */}
        <div>
          <p className="text-[var(--text-secondary)] mb-2">阅读模式</p>
          <div className="grid grid-cols-2 gap-1.5">
            {modeOptions.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setField('mode', m.id)}
                className={`py-2 px-2 border cursor-pointer ${
                  style.mode === m.id
                    ? 'bg-[var(--gold-primary)] text-[#0B0B0C] border-[var(--gold-primary)] font-medium'
                    : 'bg-[#0B0B0C] border-[var(--border-subtle)] text-[var(--text-primary)]'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {isPdf && style.mode === 'dual' && (
            <label className="mt-2.5 flex items-center justify-between border border-[var(--border-subtle)] bg-[#0B0B0C] px-2.5 py-2 cursor-pointer text-[11px] text-[var(--text-primary)]">
              <span>首页封面单独展示（[1]、[2-3]…）</span>
              <input
                type="checkbox"
                checked={Boolean(style.pdfCoverAlone)}
                onChange={(e) => setField('pdfCoverAlone', e.target.checked)}
                className="accent-[var(--gold-primary)]"
              />
            </label>
          )}

          {isPdf && (
            <p className="mt-2 text-[10px] leading-relaxed text-[var(--text-secondary)]">
              PDF 为固定版式文档，支持顶部缩放与适合页面/宽度；文本字体、段距与竖排设置已自动隐藏。
            </p>
          )}
        </div>

        {/* ── 翻页设置（总开关 + 6 效果 + 3 速 + 实时预览 + 可展开高级 DIY） ── */}
        <div className="space-y-3 pt-3 border-t border-[var(--border-subtle)]">
          <div className="flex items-center justify-between">
            <span className="text-[var(--text-primary)] font-medium">翻页设置</span>
            <button
              type="button"
              role="switch"
              aria-checked={animationSettings.enabled}
              onClick={() => setAnimField('enabled', !animationSettings.enabled)}
              className={`px-2.5 py-1 border text-[11px] font-medium cursor-pointer transition-colors ${
                animationSettings.enabled
                  ? 'bg-[var(--gold-primary)] text-[#0B0B0C] border-[var(--gold-primary)]'
                  : 'bg-[#0B0B0C] text-[var(--text-secondary)] border-[var(--border-subtle)]'
              }`}
            >
              翻页动画：{animationSettings.enabled ? '开启' : '关闭'}
            </button>
          </div>

          {!animationSettings.enabled && (
            <p className="text-[11px] text-[var(--text-secondary)] bg-[#0B0B0C] border border-[var(--border-subtle)] px-2.5 py-2">
              当前已关闭翻页动画，所有翻页操作直接切换页面；你原先选择的「
              {EFFECT_OPTIONS.find((x) => x.id === animationSettings.effect)?.label}」及自定义参数已保留。
            </p>
          )}

          {/* 翻页效果（6 种） */}
          <div className={!animationSettings.enabled ? 'opacity-65' : ''}>
            <p className="text-[var(--text-secondary)] mb-1.5">翻页效果</p>
            <div className="grid grid-cols-2 gap-1.5">
              {EFFECT_OPTIONS.map((eff) => {
                const selected = animationSettings.effect === eff.id;
                return (
                  <button
                    key={eff.id}
                    type="button"
                    onClick={() => setAnimField('effect', eff.id)}
                    className={`py-2 px-2 border text-left flex items-center justify-between gap-1 cursor-pointer ${
                      selected
                        ? 'bg-[var(--gold-primary)] text-[#0B0B0C] border-[var(--gold-primary)] font-medium'
                        : 'bg-[#0B0B0C] border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-[var(--gold-primary)]/55'
                    }`}
                  >
                    <span className="truncate">{eff.label}</span>
                    {eff.badge && (
                      <span
                        className={`text-[9px] px-1 py-0.5 shrink-0 ${
                          selected ? 'bg-[#0B0B0C]/20 text-[#0B0B0C]' : 'bg-[var(--gold-primary)]/15 text-[var(--gold-highlight)]'
                        }`}
                      >
                        {eff.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 翻页速度（「无动画」时不显示） */}
          {animationSettings.effect !== 'none' && (
            <div className={!animationSettings.enabled ? 'opacity-65' : ''}>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[var(--text-secondary)]">翻页速度</span>
                <span className="font-mono-archive text-[10px] text-[var(--gold-primary)]">
                  {animationSettings.enabled ? `${resolvedMs}ms` : '已停用'}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {SPEED_OPTIONS.map((sp) => {
                  const selected = animationSettings.speed === sp.id;
                  return (
                    <button
                      key={sp.id}
                      type="button"
                      onClick={() =>
                        onChangeAnimation({
                          ...animationSettings,
                          speed: sp.id,
                          customDuration: null,
                        })
                      }
                      title={sp.hint}
                      className={`py-1.5 px-2 border cursor-pointer ${
                        selected
                          ? 'border-[var(--gold-primary)] bg-[var(--gold-primary)]/20 text-[var(--gold-highlight)] font-medium'
                          : 'border-[var(--border-subtle)] bg-[#0B0B0C] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {sp.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 真实引擎驱动的翻页预览 */}
          <PageTransitionPreview settings={animationSettings} layoutMode={layoutMode} palette={palette} />

          {/* 高级动画设置（按所选效果动态呈现对应参数） */}
          {animationSettings.effect !== 'none' && (
            <div className="border border-[var(--border-subtle)] bg-[#0B0B0C]">
              <button
                type="button"
                onClick={() => setAdvancedAnimOpen((v) => !v)}
                className="w-full px-3 py-2 flex items-center justify-between text-[11px] text-[var(--text-primary)] hover:bg-white/5 cursor-pointer"
              >
                <span>高级动画设置（DIY）</span>
                <span className="inline-flex items-center gap-1 text-[var(--gold-primary)]">
                  {advancedAnimOpen ? '收起' : '展开'}
                  {advancedAnimOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                </span>
              </button>

              {advancedAnimOpen && (
                <div className="px-3 pb-3 pt-2 border-t border-[var(--border-subtle)] space-y-3 text-[11px]">
                  {/* A / C：经典平滑切换、覆盖、渐隐 共用时长 / 曲线 / 强度 */}
                  {(animationSettings.effect === 'smooth-slide' ||
                    animationSettings.effect === 'cover' ||
                    animationSettings.effect === 'fade') && (
                    <>
                      <div>
                        <div className="flex justify-between text-[var(--text-secondary)] mb-1">
                          <span>动画时长</span>
                          <span className="font-mono-archive text-[var(--gold-primary)]">{resolvedMs}ms</span>
                        </div>
                        <input
                          type="range"
                          min={150}
                          max={1200}
                          step={25}
                          value={animationSettings.customDuration ?? resolvedMs}
                          onChange={(e) => setAnimField('customDuration', Number(e.target.value))}
                          className="w-full accent-[var(--gold-primary)] cursor-pointer"
                        />
                      </div>

                      <div>
                        <span className="block text-[var(--text-secondary)] mb-1">动画曲线</span>
                        <div className="grid grid-cols-2 gap-1">
                          {(
                            [
                              { id: 'standard', label: '标准平滑' },
                              { id: 'natural', label: '自然缓动' },
                              { id: 'soft', label: '柔和缓入缓出' },
                              { id: 'linear', label: '线性' },
                            ] as Array<{ id: TransitionEasing; label: string }>
                          ).map((curve) => (
                            <button
                              key={curve.id}
                              type="button"
                              onClick={() => setAnimField('easing', curve.id)}
                              className={`py-1 px-2 border cursor-pointer ${
                                animationSettings.easing === curve.id
                                  ? 'border-[var(--gold-primary)] text-[var(--gold-highlight)] bg-[var(--gold-primary)]/15'
                                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
                              }`}
                            >
                              {curve.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <span className="block text-[var(--text-secondary)] mb-1">
                          {animationSettings.effect === 'smooth-slide' ? '移动强度' : '动画强度'}
                        </span>
                        <div className="grid grid-cols-3 gap-1">
                          {(
                            [
                              { id: 'light', label: '轻微' },
                              { id: 'normal', label: '标准' },
                              { id: 'strong', label: '明显' },
                            ] as Array<{ id: TransitionLevel; label: string }>
                          ).map((lvl) => (
                            <button
                              key={lvl.id}
                              type="button"
                              onClick={() => setAnimField('intensity', lvl.id)}
                              className={`py-1 px-2 border cursor-pointer ${
                                animationSettings.intensity === lvl.id
                                  ? 'border-[var(--gold-primary)] text-[var(--gold-highlight)] bg-[var(--gold-primary)]/15'
                                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
                              }`}
                            >
                              {lvl.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </>
                  )}

                  {/* 仅经典平滑切换且处于横排时显示方向自定义；竖排自动遵循从右向左 */}
                  {animationSettings.effect === 'smooth-slide' && (
                    <div>
                      <span className="block text-[var(--text-secondary)] mb-1">移动方向</span>
                      {layoutMode === 'vertical' ? (
                        <p className="text-[10px] text-[var(--text-secondary)]">
                          竖排阅读已自动遵循从右向左阅读顺序（RTL）。
                        </p>
                      ) : (
                        <div className="grid grid-cols-3 gap-1">
                          {(
                            [
                              { id: 'auto', label: '自动适配' },
                              { id: 'rtl', label: '右向左' },
                              { id: 'ltr', label: '左向右' },
                            ] as Array<{ id: SlideDirectionPref; label: string }>
                          ).map((dir) => (
                            <button
                              key={dir.id}
                              type="button"
                              onClick={() => setAnimField('slideDirection', dir.id)}
                              className={`py-1 px-2 border cursor-pointer ${
                                animationSettings.slideDirection === dir.id
                                  ? 'border-[var(--gold-primary)] text-[var(--gold-highlight)] bg-[var(--gold-primary)]/15'
                                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
                              }`}
                            >
                              {dir.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* B：纸页翻动专属 DIY 参数 */}
                  {animationSettings.effect === 'page-flip' && (
                    <>
                      <div>
                        <span className="block text-[var(--text-secondary)] mb-1">卷曲程度</span>
                        <div className="grid grid-cols-3 gap-1">
                          {(
                            [
                              { id: 'light', label: '轻微' },
                              { id: 'normal', label: '标准' },
                              { id: 'strong', label: '明显' },
                            ] as Array<{ id: TransitionLevel; label: string }>
                          ).map((lvl) => (
                            <button
                              key={lvl.id}
                              type="button"
                              onClick={() => setAnimField('flipCurl', lvl.id)}
                              className={`py-1 px-2 border cursor-pointer ${
                                animationSettings.flipCurl === lvl.id
                                  ? 'border-[var(--gold-primary)] text-[var(--gold-highlight)] bg-[var(--gold-primary)]/15'
                                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
                              }`}
                            >
                              {lvl.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <span className="block text-[var(--text-secondary)] mb-1">阴影强度</span>
                        <div className="grid grid-cols-4 gap-1">
                          {(
                            [
                              { id: 'off', label: '关闭' },
                              { id: 'soft', label: '柔和' },
                              { id: 'normal', label: '标准' },
                              { id: 'strong', label: '强烈' },
                            ] as Array<{ id: ShadowLevel; label: string }>
                          ).map((sh) => (
                            <button
                              key={sh.id}
                              type="button"
                              onClick={() => setAnimField('flipShadow', sh.id)}
                              className={`py-1 px-1 border cursor-pointer ${
                                animationSettings.flipShadow === sh.id
                                  ? 'border-[var(--gold-primary)] text-[var(--gold-highlight)] bg-[var(--gold-primary)]/15'
                                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
                              }`}
                            >
                              {sh.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <div className="flex justify-between text-[var(--text-secondary)] mb-1">
                          <span>拖动灵敏度</span>
                          <span className="font-mono-archive text-[var(--gold-primary)]">
                            {animationSettings.flipSensitivity.toFixed(2)}x
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0.6}
                          max={1.8}
                          step={0.05}
                          value={animationSettings.flipSensitivity}
                          onChange={(e) => setAnimField('flipSensitivity', Number(e.target.value))}
                          className="w-full accent-[var(--gold-primary)] cursor-pointer"
                        />
                      </div>

                      <div>
                        <div className="flex justify-between text-[var(--text-secondary)] mb-1">
                          <span>翻页完成阈值</span>
                          <span className="font-mono-archive text-[var(--gold-primary)]">
                            {animationSettings.flipThreshold}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={25}
                          max={60}
                          step={1}
                          value={animationSettings.flipThreshold}
                          onChange={(e) => setAnimField('flipThreshold', Number(e.target.value))}
                          className="w-full accent-[var(--gold-primary)] cursor-pointer"
                        />
                      </div>

                      <label className="flex items-center justify-between cursor-pointer text-[var(--text-primary)]">
                        <span>悬停角落翘起效果</span>
                        <input
                          type="checkbox"
                          checked={animationSettings.cornerLift}
                          onChange={(e) => setAnimField('cornerLift', e.target.checked)}
                          className="accent-[var(--gold-primary)]"
                        />
                      </label>

                      <div>
                        <span className="block text-[var(--text-secondary)] mb-1">纸张质感</span>
                        <div className="grid grid-cols-3 gap-1">
                          {(
                            [
                              { id: 'minimal', label: '简洁' },
                              { id: 'natural', label: '自然' },
                              { id: 'enhanced', label: '增强' },
                            ] as Array<{ id: PaperTextureLevel; label: string }>
                          ).map((tex) => (
                            <button
                              key={tex.id}
                              type="button"
                              onClick={() => setAnimField('paperTexture', tex.id)}
                              className={`py-1 px-2 border cursor-pointer ${
                                animationSettings.paperTexture === tex.id
                                  ? 'border-[var(--gold-primary)] text-[var(--gold-highlight)] bg-[var(--gold-primary)]/15'
                                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
                              }`}
                            >
                              {tex.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </>
                  )}

                  {/* D：段落接续专属参数 */}
                  {animationSettings.effect === 'paragraph' && (
                    <>
                      <div>
                        <span className="block text-[var(--text-secondary)] mb-1">衔接速度</span>
                        <div className="grid grid-cols-3 gap-1">
                          {SPEED_OPTIONS.map((sp) => (
                            <button
                              key={sp.id}
                              type="button"
                              onClick={() => setAnimField('paragraphSpeed', sp.id)}
                              className={`py-1 px-2 border cursor-pointer ${
                                animationSettings.paragraphSpeed === sp.id
                                  ? 'border-[var(--gold-primary)] text-[var(--gold-highlight)] bg-[var(--gold-primary)]/15'
                                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
                              }`}
                            >
                              {sp.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div>
                        <span className="block text-[var(--text-secondary)] mb-1">段落过渡强度</span>
                        <div className="grid grid-cols-3 gap-1">
                          {(
                            [
                              { id: 'light', label: '轻微' },
                              { id: 'normal', label: '标准' },
                              { id: 'strong', label: '明显' },
                            ] as Array<{ id: TransitionLevel; label: string }>
                          ).map((lvl) => (
                            <button
                              key={lvl.id}
                              type="button"
                              onClick={() => setAnimField('paragraphStrength', lvl.id)}
                              className={`py-1 px-2 border cursor-pointer ${
                                animationSettings.paragraphStrength === lvl.id
                                  ? 'border-[var(--gold-primary)] text-[var(--gold-highlight)] bg-[var(--gold-primary)]/15'
                                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
                              }`}
                            >
                              {lvl.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {/* 恢复翻页默认设置（只恢复翻页系统，不动字体、配色、阅读模式、进度、书签） */}
          <button
            type="button"
            onClick={onResetAnimation}
            className="w-full py-1.5 border border-[var(--border-subtle)] hover:border-[var(--gold-primary)] text-[11px] inline-flex items-center justify-center gap-1 text-[var(--text-secondary)] hover:text-[var(--gold-highlight)] cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            恢复默认设置（仅翻页动画）
          </button>
        </div>

        {/* Themes (三层视觉主题：环境 + 纸张页面 + 稳重操作界面) */}
        <div>
          <p className="text-[var(--text-secondary)] mb-2">阅读主题</p>
          <div className="grid grid-cols-2 gap-2">
            {(Object.entries(READER_THEMES) as Array<[Exclude<ReaderStyleConfig['theme'], 'custom'>, (typeof READER_THEMES)['midnight']]>).map(
              ([id, t]) => {
                const selected = style.theme === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setField('theme', id)}
                    style={{ backgroundColor: t.stageBg, borderColor: selected ? 'var(--gold-highlight)' : t.border }}
                    className={`p-1.5 border text-left cursor-pointer transition-all ${
                      selected ? 'ring-1 ring-[var(--gold-primary)]' : 'hover:opacity-95'
                    }`}
                  >
                    <div
                      style={{ backgroundColor: t.bg, color: t.text, borderColor: t.surfaceBorder }}
                      className="px-2.5 py-2 border flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-medium truncate">{t.name}</div>
                        <div className="text-[10px] opacity-65 font-mono-archive">{t.bg}</div>
                      </div>
                      <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: t.accent }} />
                    </div>
                  </button>
                );
              },
            )}
          </div>

          {/* 升级后的四色自定义配色系统 */}
          <div className="mt-2.5 border border-[var(--border-subtle)] bg-[#0B0B0C] p-2.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setField('theme', 'custom')}
                className={`px-2.5 py-1 border cursor-pointer ${
                  style.theme === 'custom'
                    ? 'bg-[var(--gold-primary)] text-[#0B0B0C] border-[var(--gold-primary)] font-medium'
                    : 'border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-[var(--gold-primary)]/60'
                }`}
              >
                自定义配色
              </button>
              <button
                type="button"
                onClick={() =>
                  onChange({
                    ...style,
                    theme: 'custom',
                    customBg: READER_THEMES.parchment.bg,
                    customStageBg: READER_THEMES.parchment.stageBg,
                    customText: READER_THEMES.parchment.text,
                    customAccent: READER_THEMES.parchment.accent,
                  })
                }
                className="inline-flex items-center gap-1 text-[10px] text-[var(--gold-primary)] hover:text-[var(--gold-highlight)] cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                恢复推荐配色
              </button>
            </div>

            {(() => {
              const effBg = normalizeHexColor(style.customBg, '#11120F');
              const effStage = normalizeHexColor(style.customStageBg || deriveStageFromSurface(effBg), '#0B0C0B');
              const effText = normalizeHexColor(style.customText, '#E8DDC8');
              const effAccent = normalizeHexColor(style.customAccent, '#C9A36A');
              const contrast = computeContrastRatio(effBg, effText);

              const channels: Array<{
                key: 'customBg' | 'customStageBg' | 'customText' | 'customAccent';
                label: string;
                value: string;
              }> = [
                { key: 'customBg', label: '阅读页面底色', value: effBg },
                { key: 'customStageBg', label: '阅读环境底色', value: effStage },
                { key: 'customText', label: '正文字体颜色', value: effText },
                { key: 'customAccent', label: '主题强调色', value: effAccent },
              ];

              const applyCustomHex = (
                key: 'customBg' | 'customStageBg' | 'customText' | 'customAccent',
                raw: string,
                fallback: string,
              ) => {
                const clean = normalizeHexColor(raw, fallback);
                onChange({
                  ...style,
                  theme: 'custom',
                  customBg: effBg,
                  customStageBg: effStage,
                  customText: effText,
                  customAccent: effAccent,
                  [key]: clean,
                });
              };

              return (
                <div className="space-y-2">
                  {/* 实时双层色板预览 */}
                  <div
                    style={{ backgroundColor: effStage }}
                    className="p-2 border border-[var(--border-subtle)] transition-colors"
                  >
                    <div
                      style={{ backgroundColor: effBg, color: effText }}
                      className="px-2.5 py-1.5 flex items-center justify-between text-[11px] shadow-sm"
                    >
                      <span className="truncate">书藏静处 · 世界于此展开</span>
                      <span
                        style={{ color: effAccent, borderColor: effAccent }}
                        className="text-[10px] font-mono-archive border-b px-0.5 shrink-0"
                      >
                        强调
                      </span>
                    </div>
                  </div>

                  {/* 四项颜色选择器 + HEX 输入 */}
                  <div className="grid grid-cols-1 gap-1.5">
                    {channels.map((ch) => (
                      <div key={ch.key} className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="text-[var(--text-secondary)] shrink-0">{ch.label}</span>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="color"
                            aria-label={ch.label}
                            value={ch.value}
                            onChange={(e) => applyCustomHex(ch.key, e.target.value, ch.value)}
                            className="w-6 h-6 bg-transparent border border-[var(--border-subtle)] cursor-pointer p-0"
                          />
                          <input
                            type="text"
                            aria-label={`${ch.label} HEX`}
                            defaultValue={ch.value}
                            key={`${ch.key}-${ch.value}`}
                            onBlur={(e) => applyCustomHex(ch.key, e.target.value, ch.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                applyCustomHex(ch.key, (e.target as HTMLInputElement).value, ch.value);
                              }
                            }}
                            maxLength={7}
                            className="w-[74px] px-1.5 py-1 bg-[#141314] border border-[var(--border-subtle)] text-[10px] font-mono-archive text-[var(--text-primary)] uppercase focus:outline-none focus:border-[var(--gold-primary)]"
                          />
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* 温和可读性对比度提示（不阻断用户选择） */}
                  <div className="flex items-center justify-between text-[10px] pt-0.5">
                    <span className="text-[var(--text-secondary)]">
                      文字对比度 <span className="font-mono-archive text-[var(--text-primary)]">{contrast}:1</span>
                    </span>
                    {contrast < 4.5 ? (
                      <span className="inline-flex items-center gap-1 text-amber-300/90">
                        <AlertTriangle className="w-3 h-3" />
                        对比度偏低，长读易疲劳
                      </span>
                    ) : (
                      <span className="text-emerald-400/85">适合长时间阅读</span>
                    )}
                  </div>
                </div>
              );
            })()}
          </div>
        </div>

        {/* Font & Upload (hidden for fixed-layout PDF & comic formats) */}
        {!isFixedVisualFormat && (
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-[var(--text-secondary)]">正文字体</span>
              <label className="inline-flex items-center gap-1 text-[11px] text-[var(--gold-primary)] hover:text-[var(--gold-highlight)] cursor-pointer">
                <Upload className="w-3 h-3" />
                上传字体
                <input type="file" accept=".ttf,.otf,.woff,.woff2" onChange={handleUploadFont} className="hidden" />
              </label>
            </div>
            <select
              value={style.fontFamily}
              onChange={(e) => setField('fontFamily', e.target.value)}
              className="w-full px-3 py-2 bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)]"
            >
              <option value="serif">衬线体 · 宋体 / Georgia</option>
              <option value="sans">无衬线 · Inter / 思源黑体</option>
              <option value="kai">楷体 · 文楷</option>
              <option value="mono">等宽 · JetBrains Mono</option>
              {customFonts.map((f) => (
                <option key={f.name} value={f.family}>
                  本地字体 · {f.family}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Sliders (hidden for fixed-layout PDF & comic formats) */}
        {!isFixedVisualFormat && (
          <div className="space-y-3">
            {[
              { key: 'fontSize' as const, label: '字号', min: 13, max: 32, step: 1, unit: 'px' },
              { key: 'fontWeight' as const, label: '字重', min: 300, max: 700, step: 100, unit: '' },
              { key: 'lineHeight' as const, label: '行间距', min: 1.2, max: 2.6, step: 0.05, unit: '' },
              { key: 'paragraphSpacing' as const, label: '段落间距', min: 0, max: 36, step: 2, unit: 'px' },
              { key: 'firstLineIndent' as const, label: '首行缩进', min: 0, max: 4, step: 1, unit: 'em' },
              { key: 'marginX' as const, label: '水平页边距', min: 16, max: 140, step: 4, unit: 'px' },
              { key: 'maxWidth' as const, label: '阅读区域宽度', min: 520, max: 1200, step: 20, unit: 'px' },
            ].map((s) => (
              <div key={s.key}>
                <div className="flex justify-between text-[var(--text-secondary)] mb-1">
                  <span>{s.label}</span>
                  <span className="font-mono-archive text-[var(--gold-primary)]">
                    {style[s.key]}
                    {s.unit}
                  </span>
                </div>
                <input
                  type="range"
                  min={s.min}
                  max={s.max}
                  step={s.step}
                  value={style[s.key]}
                  onChange={(e) => setField(s.key, Number(e.target.value))}
                  className="w-full accent-[var(--gold-primary)]"
                />
              </div>
            ))}
          </div>
        )}

        <div>
          <div className="flex justify-between text-[var(--text-secondary)] mb-1">
            <span>页面亮度滤镜</span>
            <span className="font-mono-archive text-[var(--gold-primary)]">{style.brightness}%</span>
          </div>
          <input
            type="range"
            min={45}
            max={120}
            step={5}
            value={style.brightness}
            onChange={(e) => setField('brightness', Number(e.target.value))}
            className="w-full accent-[var(--gold-primary)]"
          />
        </div>

        {/* Reading Aids Toggles */}
        <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
          <p className="text-[var(--text-secondary)]">阅读辅助显示</p>
          {[
            { key: 'showHeader' as const, label: '显示页眉（书名与章节）' },
            { key: 'showFooter' as const, label: '显示页脚（进度百分比）' },
            { key: 'showPageNumber' as const, label: '显示页码信息' },
            ...(!isFixedVisualFormat
              ? [
                  { key: 'readingRuler' as const, label: '阅读尺（Reading Ruler）' },
                  { key: 'mouseLineHighlight' as const, label: '鼠标跟随行高亮' },
                ]
              : []),
          ].map((item) => (
            <label key={item.key} className="flex items-center justify-between cursor-pointer text-[var(--text-primary)]">
              <span>{item.label}</span>
              <input
                type="checkbox"
                checked={Boolean(style[item.key])}
                onChange={(e) => setField(item.key, e.target.checked)}
                className="accent-[var(--gold-primary)]"
              />
            </label>
          ))}

          <div className="pt-1">
            <div className="flex justify-between text-[var(--text-secondary)] mb-1">
              <span>自动翻页间隔</span>
              <span className="font-mono-archive text-[var(--gold-primary)]">{style.autoPageInterval} 秒/页</span>
            </div>
            <input
              type="range"
              min={2}
              max={90}
              step={1}
              value={style.autoPageInterval}
              onChange={(e) => setField('autoPageInterval', Number(e.target.value))}
              className="w-full accent-[var(--gold-primary)]"
            />
            <p className="mt-1.5 text-[10px] leading-relaxed text-[var(--text-secondary)]">
              用右上角 ▶「自动翻页」按此间隔自动前进；分页 / 竖排模式下也可直接用鼠标滚轮翻页（滚轮一次翻一页）。
            </p>
          </div>
        </div>
      </div>

      {/* Save Actions */}
      <div className="p-3 border-t border-[var(--border-subtle)] bg-[#0B0B0C] space-y-2">
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => void onSaveScope('book')}
            className="py-2 text-xs bg-[var(--gold-primary)] text-[#0B0B0C] hover:bg-[var(--gold-highlight)] font-medium cursor-pointer"
          >
            保存为本书设置
          </button>
          <button
            type="button"
            onClick={() => void onSaveScope('global')}
            className="py-2 text-xs border border-[var(--gold-primary)]/50 text-[var(--gold-primary)] hover:bg-[var(--gold-primary)]/10 cursor-pointer"
          >
            应用为全局默认
          </button>
        </div>
        <button
          type="button"
          onClick={() => {
            onChange({ ...DEFAULT_READER_STYLE });
            void onReset();
          }}
          className="w-full py-1.5 text-[11px] inline-flex items-center justify-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <RotateCcw className="w-3 h-3" />
          恢复默认样式
        </button>
      </div>
    </aside>
  );
};
