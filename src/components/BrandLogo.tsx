import React, { useEffect, useState } from 'react';
import { Store } from 'lucide-react';
import { cacheLogoDataUrlFromUrl, loadCachedLogoDataUrl } from '../utils/branding.ts';

interface BrandLogoProps {
  logoUrl?: string | null;
  alt?: string;
  className?: string;
  iconClassName?: string;
  fallbackIcon?: React.ReactNode;
  allowDynamicFallback?: boolean;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({
  logoUrl,
  alt = 'شعار البازار',
  className = '',
  iconClassName = 'w-5 h-5',
  fallbackIcon,
  allowDynamicFallback = false,
}) => {
  const [cachedDataUrl, setCachedDataUrl] = useState<string | null>(() => loadCachedLogoDataUrl(logoUrl));
  const [loadedSrc, setLoadedSrc] = useState<string | null>(() => loadCachedLogoDataUrl(logoUrl));
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  useEffect(() => {
    const existing = loadCachedLogoDataUrl(logoUrl);
    setCachedDataUrl(existing);
    setFailedSrc(null);
    if (existing) {
      setLoadedSrc(existing);
    }

    if (!logoUrl) return;
    let active = true;
    void cacheLogoDataUrlFromUrl(logoUrl).then((dataUrl) => {
      if (!active || !dataUrl) return;
      setCachedDataUrl(dataUrl);
      setLoadedSrc(dataUrl);
    });
    return () => {
      active = false;
    };
  }, [logoUrl]);

  const effectiveSrc = cachedDataUrl || logoUrl || (allowDynamicFallback ? '/api/system/app-icon.png' : null);
  const showImage = Boolean(effectiveSrc && failedSrc !== effectiveSrc);
  const isReady = Boolean(effectiveSrc && (effectiveSrc.startsWith('data:') || loadedSrc === effectiveSrc));

  return (
    <div className={`relative flex items-center justify-center overflow-hidden ${className}`}>
      {(!showImage || !isReady) && (
        <span className="flex items-center justify-center pointer-events-none">
          {fallbackIcon ?? <Store className={iconClassName} />}
        </span>
      )}
      {showImage && effectiveSrc && (
        <img
          src={effectiveSrc}
          alt={alt}
          referrerPolicy="no-referrer"
          decoding="sync"
          loading="eager"
          onLoad={() => setLoadedSrc(effectiveSrc)}
          onError={() => setFailedSrc(effectiveSrc)}
          className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-150 ${
            isReady ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
    </div>
  );
};
