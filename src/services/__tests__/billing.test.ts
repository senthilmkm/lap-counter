import { getPackagePricingDetails, initBilling, __resetBillingForTests } from '../billing';
import Purchases, { PurchasesPackage } from 'react-native-purchases';
import { Platform } from 'react-native';

describe('billing service - initBilling Apple Search Ads attribution', () => {
  const originalOS = Platform.OS;
  const setOS = (os: string) => Object.defineProperty(Platform, 'OS', { value: os, configurable: true });

  beforeEach(() => {
    __resetBillingForTests();
    jest.clearAllMocks();
  });

  afterAll(() => setOS(originalOS));

  it('enables AdServices attribution token collection on iOS after configure', async () => {
    setOS('ios');
    await initBilling();
    expect(Purchases.configure).toHaveBeenCalledTimes(1);
    expect(Purchases.enableAdServicesAttributionTokenCollection).toHaveBeenCalledTimes(1);
  });

  it('does not enable AdServices attribution on Android', async () => {
    setOS('android');
    await initBilling();
    expect(Purchases.configure).toHaveBeenCalledTimes(1);
    expect(Purchases.enableAdServicesAttributionTokenCollection).not.toHaveBeenCalled();
  });

  it('keeps billing initialized even if attribution collection fails', async () => {
    setOS('ios');
    (Purchases.enableAdServicesAttributionTokenCollection as jest.Mock).mockRejectedValueOnce(new Error('adservices'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(initBilling()).resolves.toBeUndefined();
    // Second call is a no-op because initialization already succeeded
    await initBilling();
    expect(Purchases.configure).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('skips attribution when configure fails', async () => {
    setOS('ios');
    (Purchases.configure as jest.Mock).mockRejectedValueOnce(new Error('configure failed'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await initBilling();
    expect(Purchases.enableAdServicesAttributionTokenCollection).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('billing service - getPackagePricingDetails', () => {
  it('returns default 7-day free trial fallback details for annual tier when pkg is undefined', () => {
    const details = getPackagePricingDetails(undefined, 'annual', '$29.99/yr', 'Save 50%!');
    expect(details.hasTrial).toBe(true);
    expect(details.title).toBe('Start 7-Day Free Trial');
    expect(details.subtext).toContain('7 days free, then $29.99/yr ($2.50/mo) • Save 50%!');
    expect(details.trialDurationText).toBe('7 Days');
  });

  it('returns default 7-day free trial fallback details for monthly tier when pkg is undefined', () => {
    const details = getPackagePricingDetails(undefined, 'monthly', '$4.99/mo');
    expect(details.hasTrial).toBe(true);
    expect(details.title).toBe('Try Monthly (7 Days Free)');
    expect(details.subtext).toContain('7 days free, then $4.99/mo • Cancel anytime');
    expect(details.trialDurationText).toBe('7 Days');
  });

  it('formats dynamic StoreKit pricing with 7-day free trial for annual package', () => {
    const mockAnnualPkg: Partial<PurchasesPackage> = {
      identifier: '$rc_annual',
      product: {
        identifier: 'orbit_pro_yearly',
        description: 'Yearly access',
        title: 'Orbit Pro Annual',
        price: 29.99,
        priceString: '$29.99',
        currencyCode: 'USD',
        introPrice: {
          price: 0,
          priceString: '$0.00',
          cycles: 1,
          period: 'P1W',
          periodUnit: 'DAY',
          periodNumberOfUnits: 7,
        },
      } as any,
    };

    const details = getPackagePricingDetails(mockAnnualPkg as PurchasesPackage, 'annual', '$29.99/yr');
    expect(details.hasTrial).toBe(true);
    expect(details.title).toBe('Start 7 Days Free Trial');
    expect(details.subtext).toContain('$2.50/mo');
  });

  it('formats dynamic StoreKit pricing with 7-day free trial for monthly package', () => {
    const mockMonthlyPkg: Partial<PurchasesPackage> = {
      identifier: '$rc_monthly',
      product: {
        identifier: 'orbit_pro_monthly',
        description: 'Monthly access',
        title: 'Orbit Pro Monthly',
        price: 4.99,
        priceString: '$4.99',
        currencyCode: 'USD',
        introPrice: {
          price: 0,
          priceString: '$0.00',
          cycles: 1,
          period: 'P1W',
          periodUnit: 'DAY',
          periodNumberOfUnits: 7,
        },
      } as any,
    };

    const details = getPackagePricingDetails(mockMonthlyPkg as PurchasesPackage, 'monthly', '$4.99/mo');
    expect(details.hasTrial).toBe(true);
    expect(details.title).toBe('Try Monthly (7 Days Free)');
    expect(details.subtext).toContain('7 Days free, then $4.99/month • Cancel anytime');
  });
});
