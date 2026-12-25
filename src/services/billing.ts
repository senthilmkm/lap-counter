import { Platform } from 'react-native';
import Purchases, { LOG_LEVEL, PurchasesPackage } from 'react-native-purchases';

// RevenueCat public API keys (standard placeholder credentials)
const REVENUECAT_API_KEY_IOS = 'appl_hhONivyagToIIjpLwFhvoOcGnfB';
const REVENUECAT_API_KEY_ANDROID = 'goog_placeholder_android_api_key';

const ENTITLEMENT_PREMIUM = 'pro';

let isInitialized = false;

/**
 * Initializes the RevenueCat Purchases client.
 * Securely handles offline caches and maps keys for the correct operating system.
 */
export async function initBilling(): Promise<void> {
  if (isInitialized) return;

  // Set debug logs in development mode
  if (__DEV__) {
    Purchases.setLogLevel(LOG_LEVEL.DEBUG);
  }

  const apiKey = Platform.OS === 'ios' ? REVENUECAT_API_KEY_IOS : REVENUECAT_API_KEY_ANDROID;
  
  try {
    await Purchases.configure({ apiKey });
    isInitialized = true;
  } catch (error) {
    console.warn('RevenueCat failed to initialize:', error);
    return;
  }

  // Collect the Apple Search Ads attribution token on iOS so RevenueCat can
  // attribute trials, conversions, and cancellations to campaigns/keywords.
  // Isolated so a failure here never affects purchases.
  if (
    Platform.OS === 'ios' &&
    typeof Purchases.enableAdServicesAttributionTokenCollection === 'function'
  ) {
    try {
      await Purchases.enableAdServicesAttributionTokenCollection();
    } catch (attrError) {
      console.warn('RevenueCat AdServices attribution failed:', attrError);
    }
  }
}

/** Test-only helper to reset billing initialization state between tests. */
export function __resetBillingForTests(): void {
  isInitialized = false;
}

/**
 * Queries the active entitlements of the user to check if they have premium.
 * If offline, this checks cached settings securely.
 */
export async function isUserPremium(): Promise<boolean> {
  try {
    await initBilling();
    const customerInfo = await Purchases.getCustomerInfo();
    return customerInfo.entitlements.active[ENTITLEMENT_PREMIUM] !== undefined;
  } catch (error) {
    console.warn('Failed to query entitlement status:', error);
    return false;
  }
}

/**
 * Queries the active subscription tier (free, monthly, or annual).
 */
export async function getActiveSubscriptionTier(): Promise<'free' | 'monthly' | 'annual'> {
  try {
    await initBilling();
    const customerInfo = await Purchases.getCustomerInfo();
    const entitlement = customerInfo.entitlements.active[ENTITLEMENT_PREMIUM];
    if (!entitlement) return 'free';
    const prodId = entitlement.productIdentifier.toLowerCase();
    if (prodId.includes('annual') || prodId.includes('year') || prodId.includes('yr')) {
      return 'annual';
    }
    if (prodId.includes('monthly') || prodId.includes('month') || prodId.includes('mo')) {
      return 'monthly';
    }
    return 'monthly';
  } catch (error) {
    console.warn('Failed to query subscription tier:', error);
    return 'free';
  }
}

/**
 * Retrieves available purchase packages (Monthly, Annual).
 */
export async function getSubscriptionPackages(): Promise<PurchasesPackage[]> {
  try {
    await initBilling();
    const offerings = await Purchases.getOfferings();
    if (offerings.current && offerings.current.availablePackages.length > 0) {
      return offerings.current.availablePackages;
    }
    return [];
  } catch (error) {
    console.warn('Failed to get subscription offerings:', error);
    return [];
  }
}

/**
 * Launches the purchase flow for a package.
 * Returns true if the purchase succeeded and premium entitlement is active.
 */
export async function purchaseSubscription(pkg: PurchasesPackage): Promise<boolean> {
  try {
    await initBilling();
    const { customerInfo } = await Purchases.purchasePackage(pkg);
    return customerInfo.entitlements.active[ENTITLEMENT_PREMIUM] !== undefined;
  } catch (error) {
    // Handle cancel or payment errors
    if ((error as any).userCancelled) {
      console.log('User cancelled purchase.');
    } else {
      console.warn('Purchase subscription error:', error);
    }
    return false;
  }
}

/**
 * Restores past transactions and returns true if the entitlement is active.
 */
export async function restorePurchases(): Promise<boolean> {
  try {
    await initBilling();
    const customerInfo = await Purchases.restorePurchases();
    return customerInfo.entitlements.active[ENTITLEMENT_PREMIUM] !== undefined;
  } catch (error) {
    console.warn('Failed to restore purchases:', error);
    return false;
  }
}

export interface PackagePricingDetails {
  title: string;
  subtext: string;
  priceLabel: string;
  hasTrial: boolean;
  trialDurationText: string;
}

/**
 * Derives user-facing trial and pricing text dynamically from StoreKit / RevenueCat packages,
 * falling back smoothly to remote/local pricing.json configuration when offline.
 */
export function getPackagePricingDetails(
  pkg: PurchasesPackage | undefined,
  tier: 'annual' | 'monthly',
  fallbackPriceLabel: string,
  fallbackSaveLabel?: string
): PackagePricingDetails {
  const trialDurationText = '7 Days';

  if (!pkg || !pkg.product) {
    if (tier === 'annual') {
      return {
        title: 'Start 7-Day Free Trial',
        subtext: `7 days free, then ${fallbackPriceLabel} ($2.50/mo) • ${fallbackSaveLabel || 'Save 50%!'}`,
        priceLabel: fallbackPriceLabel,
        hasTrial: true,
        trialDurationText,
      };
    } else {
      return {
        title: 'Try Monthly (7 Days Free)',
        subtext: `7 days free, then ${fallbackPriceLabel} • Cancel anytime`,
        priceLabel: fallbackPriceLabel,
        hasTrial: true,
        trialDurationText,
      };
    }
  }

  const product = pkg.product;
  const priceString = product.priceString || fallbackPriceLabel;
  const intro = product.introPrice;
  // If StoreKit returns a free trial intro offer (intro.price === 0)
  const hasTrial = intro ? intro.price === 0 : true;

  let dynamicDuration = trialDurationText;
  if (intro && intro.periodNumberOfUnits) {
    const unit = intro.periodUnit ? intro.periodUnit.toLowerCase() : 'day';
    dynamicDuration = `${intro.periodNumberOfUnits} ${unit.includes('week') ? (intro.periodNumberOfUnits === 1 ? 'Week' : 'Weeks') : (intro.periodNumberOfUnits === 1 ? 'Day' : 'Days')}`;
  }

  if (tier === 'annual') {
    const monthlyEquivalent = product.price ? `$${(product.price / 12).toFixed(2)}/mo` : '$2.50/mo';
    return {
      title: hasTrial ? `Start ${dynamicDuration} Free Trial` : `Subscribe Annual: ${priceString}`,
      subtext: hasTrial
        ? `${dynamicDuration} free, then ${priceString}/year (${monthlyEquivalent}) • Save 50%!`
        : `${priceString}/year (${monthlyEquivalent}) • Save 50%!`,
      priceLabel: priceString,
      hasTrial,
      trialDurationText: dynamicDuration,
    };
  } else {
    return {
      title: hasTrial ? `Try Monthly (${dynamicDuration} Free)` : `Subscribe Monthly: ${priceString}`,
      subtext: hasTrial
        ? `${dynamicDuration} free, then ${priceString}/month • Cancel anytime`
        : `${priceString}/month • Cancel anytime`,
      priceLabel: priceString,
      hasTrial,
      trialDurationText: dynamicDuration,
    };
  }
}
