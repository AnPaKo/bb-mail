/**
 * Self-contained PhotoSwipe v5 styles + BB safe-area / caption tweaks.
 * Injected once into document.head so portaled PhotoSwipe overlays render
 * identically regardless of host Tailwind utility coverage.
 */
const PSWP_STYLE_ELEMENT_ID = "bb-email-photoswipe-styles";

const PSWP_CSS = `
.pswp{--pswp-bg:#000;--pswp-placeholder-bg:#14161a;--pswp-root-z-index:100000;--pswp-preloader-color:rgba(255,255,255,.25);--pswp-preloader-color-secondary:rgba(255,255,255,.92);--pswp-icon-color:#fff;--pswp-icon-color-secondary:#222;--pswp-icon-stroke-color:#111;--pswp-icon-stroke-width:1.5px;--pswp-error-text-color:#fff;position:fixed;inset:0;width:100%;height:100%;z-index:var(--pswp-root-z-index);display:none;touch-action:none;outline:0;opacity:.003;contain:layout style size;-webkit-tap-highlight-color:transparent}
.pswp:focus{outline:0}
.pswp *{box-sizing:border-box}
.pswp img{max-width:none}
.pswp--open{display:block}
.pswp,.pswp__bg{transform:translateZ(0);will-change:opacity}
.pswp__bg{opacity:.005;background:var(--pswp-bg)}
.pswp,.pswp__scroll-wrap{overflow:hidden}
.pswp__scroll-wrap,.pswp__bg,.pswp__container,.pswp__item,.pswp__content,.pswp__img,.pswp__zoom-wrap{position:absolute;top:0;left:0;width:100%;height:100%}
.pswp__img,.pswp__zoom-wrap{width:auto;height:auto}
.pswp--click-to-zoom.pswp--zoom-allowed .pswp__img{cursor:zoom-in}
.pswp--click-to-zoom.pswp--zoomed-in .pswp__img{cursor:grab}
.pswp--click-to-zoom.pswp--zoomed-in .pswp__img:active{cursor:grabbing}
.pswp--no-mouse-drag.pswp--zoomed-in .pswp__img,.pswp--no-mouse-drag.pswp--zoomed-in .pswp__img:active,.pswp__img{cursor:zoom-out}
.pswp__container,.pswp__img,.pswp__button,.pswp__counter{-webkit-user-select:none;user-select:none}
.pswp__item{z-index:1;overflow:hidden}
.pswp__hidden{display:none!important}
.pswp__content{pointer-events:none}
.pswp__content>*{pointer-events:auto}
.pswp__error-msg-container{display:grid}
.pswp__error-msg{margin:auto;font-size:14px;line-height:1.4;color:var(--pswp-error-text-color);padding:12px 18px;border-radius:8px;background:rgba(255,255,255,.08)}
.pswp .pswp__hide-on-close{opacity:.005;will-change:opacity;transition:opacity var(--pswp-transition-duration) cubic-bezier(.4,0,.22,1);z-index:20;pointer-events:none}
.pswp--ui-visible .pswp__hide-on-close{opacity:1;pointer-events:auto}
.pswp__button{position:relative;display:flex;align-items:center;justify-content:center;width:48px;height:52px;padding:0;margin:0;overflow:hidden;cursor:pointer;background:none;border:0;box-shadow:none;opacity:.92;color:#fff;-webkit-appearance:none;-webkit-touch-callout:none}
.pswp__button:hover,.pswp__button:active,.pswp__button:focus{transition:none;padding:0;background:none;border:0;box-shadow:none;opacity:1;outline:0}
.pswp__button:disabled{opacity:.3;cursor:auto}
.pswp__icn{fill:var(--pswp-icon-color);color:var(--pswp-icon-color-secondary);position:absolute;top:10px;left:8px;width:32px;height:32px;overflow:hidden;pointer-events:none}
.pswp__icn-shadow{stroke:var(--pswp-icon-stroke-color);stroke-width:var(--pswp-icon-stroke-width);fill:none}
div.pswp__img--placeholder,.pswp__img--with-bg{background:var(--pswp-placeholder-bg)}
.pswp__top-bar{position:absolute;left:0;top:var(--bb-safe-area-top,env(safe-area-inset-top,0px));width:100%;height:52px;display:flex;flex-direction:row;align-items:center;justify-content:flex-end;padding:0 6px;z-index:25;pointer-events:none!important;background:linear-gradient(to bottom,rgba(0,0,0,.62),rgba(0,0,0,0))}
.pswp__top-bar>*{pointer-events:auto;will-change:opacity}
.pswp__button--close{margin-right:2px}
.pswp__button--download svg{width:20px;height:20px;display:block;pointer-events:none}
.pswp__button--arrow{position:absolute;top:50%;transform:translateY(-50%);width:48px;height:48px;border-radius:9999px;background:rgba(0,0,0,.52);border:1px solid rgba(255,255,255,.16);z-index:22}
.pswp__button--arrow:hover{background:rgba(0,0,0,.78);border-color:rgba(255,255,255,.28)}
.pswp__button--arrow:disabled{display:none;cursor:default}
.pswp__button--arrow .pswp__icn{position:static;width:28px;height:28px;margin:0;background:none;border-radius:0}
.pswp--one-slide .pswp__button--arrow{display:none}
.pswp--touch .pswp__button--arrow{display:none!important}
.pswp--has_mouse .pswp__button--arrow{display:flex}
@media (hover:none),(pointer:coarse){.pswp__button--arrow{display:none!important}}
.pswp__button--arrow--prev{left:14px;right:auto}
.pswp__button--arrow--next{right:14px;left:auto}
.pswp__button--arrow--next .pswp__icn{transform:scale(-1,1)}
.pswp__button--zoom{display:none}
.pswp--zoom-allowed .pswp__button--zoom{display:flex}
.pswp--zoomed-in .pswp__zoom-icn-bar-v{display:none}
.pswp__preloader{position:relative;overflow:hidden;width:48px;height:52px;margin-right:auto}
.pswp__preloader .pswp__icn{opacity:0;transition:opacity .2s linear;animation:pswp-clockwise 600ms linear infinite}
.pswp__preloader--active .pswp__icn{opacity:.85}
@keyframes pswp-clockwise{0%{transform:rotate(0deg)}100%{transform:rotate(360deg)}}
.pswp__counter{height:30px;margin-inline-start:12px;font-size:14px;font-weight:500;font-variant-numeric:tabular-nums;line-height:30px;color:#fff;text-shadow:0 1px 3px rgba(0,0,0,.75);opacity:.92}
.pswp--one-slide .pswp__counter{display:none}
.pswp__bb-caption{position:absolute;left:0;right:0;bottom:0;z-index:20;pointer-events:none;padding:24px 16px calc(12px + var(--bb-safe-area-bottom,env(safe-area-inset-bottom,0px)));text-align:center;font-size:13px;line-height:1.35;color:rgba(255,255,255,.92);text-shadow:0 1px 3px rgba(0,0,0,.85);background:linear-gradient(to top,rgba(0,0,0,.68),rgba(0,0,0,0));white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
`;

export const ensurePhotoSwipeStyles = (): void => {
  if (typeof document === "undefined") return;
  let style = document.getElementById(PSWP_STYLE_ELEMENT_ID) as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement("style");
    style.id = PSWP_STYLE_ELEMENT_ID;
    document.head.appendChild(style);
  }
  if (style.textContent !== PSWP_CSS) {
    style.textContent = PSWP_CSS;
  }
};
