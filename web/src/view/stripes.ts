import type { Material } from "three";

/** Pixels from one stripe to the next, how wide one is, and how dark, as in pictures from Python. */
const STRIPE = { every: 14, width: 1.5, shade: 0.55 };

/**
 * Draws dark stripes over a material, for what a section view cut through. They lean one way or the
 * other, so that two parts beside each other can be told apart.
 */
export function striped<Kind extends Material>(material: Kind, leansBack: boolean): Kind {
  const prepare = material.onBeforeCompile.bind(material);
  const key = material.customProgramCacheKey.bind(material);
  material.onBeforeCompile = (shader, renderer) => {
    prepare(shader, renderer);
    const pixel = renderer.getPixelRatio();
    shader.uniforms.stripe = { value: [STRIPE.every * pixel, STRIPE.width * pixel] };
    shader.uniforms.stripeLean = { value: leansBack ? -1 : 1 };
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform vec2 stripe;\nuniform float stripeLean;",
      )
      .replace(
        "#include <dithering_fragment>",
        `#include <dithering_fragment>
        if (mod(gl_FragCoord.x + stripeLean * gl_FragCoord.y, stripe.x) < stripe.y)
          gl_FragColor.rgb *= ${STRIPE.shade};`,
      );
  };
  material.customProgramCacheKey = () => `${key()} striped`;
  return material;
}
