"use client";

import Image from "next/image";
import { useState } from "react";
import { imageSourceProps } from "@/lib/common/imageSource";

export const ImageWithFallback = (
  props: React.ComponentProps<typeof Image> & { fallbackSrc: string },
) => {
  const { src, fallbackSrc, alt, ...rest } = props;
  const [imgSrc, setImgSrc] = useState(src);
  const sourceProps =
    typeof imgSrc === "string"
      ? imageSourceProps(imgSrc)
      : { loader: undefined, unoptimized: false };
  return (
    <Image
      {...rest}
      alt={alt ?? ""}
      loader={rest.loader ?? sourceProps.loader}
      unoptimized={rest.unoptimized ?? sourceProps.unoptimized}
      src={imgSrc}
      onError={() => {
        setImgSrc(fallbackSrc);
      }}
    />
  );
};
