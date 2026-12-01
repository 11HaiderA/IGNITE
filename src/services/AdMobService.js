// MATCH STICKS — Production AdMob Service for Interstitial Ads
// App ID: ca-app-pub-8090216489030865~3376119637
// Ad Unit ID: ca-app-pub-8090216489030865/3874939391

export const ADMOB_APP_ID = 'ca-app-pub-8090216489030865~3376119637';
export const ADMOB_INTERSTITIAL_ID = 'ca-app-pub-8090216489030865/3874939391';

let GoogleMobileAds = null;
let isNativeAdMobAvailable = false;
let checkedNative = false;

function getGoogleMobileAds() {
  if (checkedNative) return GoogleMobileAds;
  checkedNative = true;
  try {
    const mod = require('react-native-google-mobile-ads');
    if (mod) {
      GoogleMobileAds = mod;
      isNativeAdMobAvailable = true;
      return GoogleMobileAds;
    }
  } catch (_e) {
    isNativeAdMobAvailable = false;
    GoogleMobileAds = null;
  }
  return null;
}

class AdMobManager {
  constructor() {
    this.interstitial = null;
    this.isLoaded = false;
    this.isLoading = false;
    this.initStarted = false;
    this.onAdClosedCallback = null;
    this.pendingShowCallback = null;
    this.retryTimeout = null;
    this.reloadTimeout = null;
    this.retryAttempts = 0;
    this.unsubscribers = [];
    this.lastStatus = 'idle';
    this.lastError = null;
  }

  async initialize() {
    if (this.initStarted) return;
    this.initStarted = true;

    try {
      const gma = getGoogleMobileAds();
      if (!gma) {
        this.lastStatus = 'native-unavailable';
        return;
      }

      const initFn = gma.default || gma.MobileAds || gma;
      if (typeof initFn === 'function') {
        this.lastStatus = 'initializing';
        await initFn().initialize();
      }
      this.lastStatus = 'initialized';
      this.createAndLoad();
    } catch (e) {
      this.lastStatus = 'init-error';
      this.lastError = e?.message || String(e);
      if (__DEV__) console.warn('AdMob initialize error:', e);
    }
  }

  scheduleReload(delayMs = 350) {
    if (this.reloadTimeout) {
      clearTimeout(this.reloadTimeout);
      this.reloadTimeout = null;
    }
    this.reloadTimeout = setTimeout(() => {
      this.reloadTimeout = null;
      this.createAndLoad();
    }, delayMs);
  }

  // Google Mobile Ads requires a fresh InterstitialAd instance for each impression.
  // We ONLY load the real production ad unit ID (no test ads).
  createAndLoad() {
    if (this.isLoading || this.isLoaded) return;

    if (this.retryTimeout) {
      clearTimeout(this.retryTimeout);
      this.retryTimeout = null;
    }

    const gma = getGoogleMobileAds();
    if (!gma) return;

    try {
      const InterstitialAd = gma.InterstitialAd || (gma.default && gma.default.InterstitialAd);
      const AdEventType = gma.AdEventType || (gma.default && gma.default.AdEventType);

      if (!InterstitialAd || !AdEventType) return;

      // Clean up previous listeners & instance
      this.cleanUpCurrentAd();

      // Request full real ad demand (do not restrict to non-personalized only)
      this.interstitial = InterstitialAd.createForAdRequest(ADMOB_INTERSTITIAL_ID);

      const unsubLoaded = this.interstitial.addAdEventListener(AdEventType.LOADED, () => {
        this.isLoaded = true;
        this.isLoading = false;
        this.retryAttempts = 0;
        this.lastStatus = 'loaded';
        this.lastError = null;
        if (this.retryTimeout) {
          clearTimeout(this.retryTimeout);
          this.retryTimeout = null;
        }

        // If an ad show request was waiting for the load to finish:
        if (this.pendingShowCallback) {
          const showFn = this.pendingShowCallback;
          this.pendingShowCallback = null;
          showFn(true);
        }
      });

      const unsubClosed = this.interstitial.addAdEventListener(AdEventType.CLOSED, () => {
        this.isLoaded = false;
        this.isLoading = false;
        this.lastStatus = 'closed';
        if (this.onAdClosedCallback) {
          const cb = this.onAdClosedCallback;
          this.onAdClosedCallback = null;
          cb();
        }
        // Destroy spent instance and wait briefly for Activity resume before loading next ad
        this.cleanUpCurrentAd();
        this.scheduleReload(350);
      });

      const unsubError = this.interstitial.addAdEventListener(AdEventType.ERROR, (error) => {
        this.isLoaded = false;
        this.isLoading = false;
        const errCode = error?.code || error?.reason || 'error';
        const errMsg = error?.message || '';
        this.lastStatus = `error:${errCode}`;
        this.lastError = `${errCode}${errMsg ? ` - ${errMsg}` : ''}`;
        if (__DEV__) console.warn('AdMob Interstitial load error:', error);

        // If mid-show or show requested, notify pending show
        if (this.pendingShowCallback) {
          const showFn = this.pendingShowCallback;
          this.pendingShowCallback = null;
          showFn(false);
        }

        if (this.onAdClosedCallback) {
          const cb = this.onAdClosedCallback;
          this.onAdClosedCallback = null;
          cb();
        }

        this.cleanUpCurrentAd();

        // Retry loading the real ad with backoff
        this.retryAttempts = Math.min(this.retryAttempts + 1, 4);
        const delay = Math.min(20000, 3000 * Math.pow(1.5, this.retryAttempts - 1));
        if (this.retryTimeout) clearTimeout(this.retryTimeout);
        this.retryTimeout = setTimeout(() => {
          this.retryTimeout = null;
          this.createAndLoad();
        }, delay);
      });

      this.unsubscribers = [unsubLoaded, unsubClosed, unsubError];
      this.isLoading = true;
      this.lastStatus = 'loading';
      this.interstitial.load();
    } catch (e) {
      this.isLoading = false;
      this.isLoaded = false;
      this.lastStatus = 'create-error';
      this.lastError = e?.message || String(e);
      if (this.pendingShowCallback) {
        const showFn = this.pendingShowCallback;
        this.pendingShowCallback = null;
        showFn(false);
      }
      if (__DEV__) console.warn('Error creating AdMob interstitial:', e);
    }
  }

  cleanUpCurrentAd() {
    if (this.unsubscribers && this.unsubscribers.length > 0) {
      this.unsubscribers.forEach((unsub) => {
        if (typeof unsub === 'function') {
          try {
            unsub();
          } catch (_e) { }
        }
      });
      this.unsubscribers = [];
    }
    if (this.interstitial) {
      try {
        if (typeof this.interstitial.destroy === 'function') {
          this.interstitial.destroy();
        }
      } catch (_e) { }
      this.interstitial = null;
    }
  }

  getDiagnostics() {
    return {
      unitId: ADMOB_INTERSTITIAL_ID,
      status: this.lastStatus,
      error: this.lastError,
      isLoaded: this.isLoaded,
      isLoading: this.isLoading,
    };
  }

  _presentLoadedAd({ onComplete, onFallback }) {
    this.onAdClosedCallback = onComplete;
    try {
      const showPromise = this.interstitial.show();
      if (showPromise && typeof showPromise.catch === 'function') {
        showPromise.catch((err) => {
          this.lastStatus = 'show-rejected';
          this.lastError = err?.message || String(err);
          this.onAdClosedCallback = null;
          this.isLoaded = false;
          this.isLoading = false;
          this.cleanUpCurrentAd();
          if (onFallback) {
            onFallback();
          } else if (onComplete) {
            onComplete();
          }
          this.scheduleReload(500);
        });
      }
      return true;
    } catch (err) {
      this.lastStatus = 'show-threw';
      this.lastError = err?.message || String(err);
      if (__DEV__) console.warn('AdMob show exception:', err);
      this.onAdClosedCallback = null;
      this.isLoaded = false;
      this.isLoading = false;
      this.cleanUpCurrentAd();
      if (onFallback) {
        onFallback();
      } else if (onComplete) {
        onComplete();
      }
      this.scheduleReload(500);
      return false;
    }
  }

  showInterstitial({ onComplete, onFallback }) {
    const gma = getGoogleMobileAds();

    if (!isNativeAdMobAvailable || !gma) {
      if (onFallback) {
        onFallback();
      } else if (onComplete) {
        onComplete();
      }
      return false;
    }

    // 1. If ad is loaded and ready, show immediately!
    if (this.isLoaded && this.interstitial) {
      return this._presentLoadedAd({ onComplete, onFallback });
    }

    // 2. If ad is currently loading or needs to start loading, wait up to 3.5 seconds for it!
    if (!this.isLoading) {
      this.createAndLoad();
    }

    let finished = false;
    const timeoutId = setTimeout(() => {
      if (!finished) {
        finished = true;
        this.pendingShowCallback = null;
        if (onFallback) {
          onFallback();
        } else if (onComplete) {
          onComplete();
        }
      }
    }, 3500);

    this.pendingShowCallback = (success) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeoutId);

      if (success && this.interstitial) {
        this._presentLoadedAd({ onComplete, onFallback });
      } else {
        if (onFallback) {
          onFallback();
        } else if (onComplete) {
          onComplete();
        }
      }
    };

    return true;
  }
}

export const adMobService = new AdMobManager();
export default adMobService;
