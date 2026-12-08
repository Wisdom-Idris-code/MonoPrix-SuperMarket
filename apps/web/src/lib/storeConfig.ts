import { useEffect, useState } from 'react';
import { apiGet } from './api';

export type StoreConfig = { currency: string; deliveryFee: string };

let pendingConfig: Promise<StoreConfig> | null = null;

// The API owns the delivery fee because it computes the order total. Cache one request per page load.
// A failed request clears the cache so the next component to mount retries.
export function loadStoreConfig(): Promise<StoreConfig> {
  if (!pendingConfig) {
    pendingConfig = apiGet<StoreConfig>('/store/config').catch((error: unknown) => {
      pendingConfig = null;
      throw error;
    });
  }
  return pendingConfig;
}

// Returns the delivery fee once it has loaded, or null while loading or if loading failed.
// Callers must show "calculated at checkout" for null rather than a guessed amount.
export function useDeliveryFee(): number | null {
  const [fee, setFee] = useState<number | null>(null);
  useEffect(() => {
    let active = true;
    loadStoreConfig()
      .then((config) => {
        if (active) setFee(Number(config.deliveryFee));
      })
      .catch((error: unknown) => {
        console.error('Unable to load the delivery fee:', error);
      });
    return () => {
      active = false;
    };
  }, []);
  return fee;
}
