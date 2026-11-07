import { getPackagePricingDetails } from '../billing';
import { PurchasesPackage } from 'react-native-purchases';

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
