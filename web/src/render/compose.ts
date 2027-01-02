import { Color, HalfFloatType, LinearFilter, NoBlending, type Texture } from "three";
import {
  float,
  ivec2,
  log2,
  max,
  mix,
  screenCoordinate,
  screenUV,
  sRGBTransferEOTF,
  sRGBTransferOETF,
  texture,
  textureLoad,
  uniform,
  vec3,
  vec4,
  wgslFn,
} from "three/tsl";
import {
  MeshBasicNodeMaterial,
  type Node,
  QuadMesh,
  RenderTarget,
  type WebGPURenderer,
} from "three/webgpu";

import { FILMIC, GROUND_BRIGHTER } from "@/view/lightBox";
import { linear } from "@/view/realMaterial";

import type { Subject } from "./scene";

/*
 * What becomes of a render. The parts, how much of each pixel they cover, and the shadow on the ground
 * stay apart until the very end. So another color behind them only needs them put together again.
 */

/**
 * How much a pixel counts as covered where there is nothing. It is too little to see, and tells such a
 * pixel from one that has no sample yet, which has 0.
 */
export const NOTHING = 1e-4;

/** `filmic` of `lightBox.ts`, for the graphics chip. It gives back amounts of light too. */
function filmic(light: Node<"vec3">): Node<"vec3"> {
  const stops = log2(max(light.mul(FILMIC.exposure / 0.18), 1e-10));
  const at = stops.sub(FILMIC.middle).div(FILMIC.half).clamp(-1, 1);
  const shown = FILMIC.powers.reduceRight<Node<"vec3">>(
    (sum, power) => sum.mul(at).add(power),
    vec3(0),
  );
  // The types lose what this gives back.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return sRGBTransferEOTF(shown.clamp(0, 1)) as Node<"vec3">;
}

/** From an amount of light to what is written for a screen. The types lose what comes back. */
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const onScreen = (light: Node<"vec3">) => sRGBTransferOETF(light) as Node<"vec3">;

export const pictureOf = (width = 1, height = 1) =>
  new RenderTarget(width, height, {
    type: HalfFloatType,
    depthBuffer: false,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
  });

/** Draws the same on every pixel of a picture, or of the canvas. */
function makeQuad(renderer: WebGPURenderer, color: Node<"vec4">) {
  const material = new MeshBasicNodeMaterial({ blending: NoBlending, depthTest: false });
  material.outputNode = color;
  const quad = new QuadMesh(material);
  return {
    draw(target: RenderTarget | null) {
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      quad.render(renderer);
      renderer.setRenderTarget(before);
    },
    dispose: () => material.dispose(),
  };
}

const here = ivec2(screenCoordinate.xy);

/** The color of the nearest pixels that have one, for a pixel without. */
const spread = wgslFn(/* wgsl */ `
  fn spread(picture: texture_2d<f32>, here: vec2i) -> vec4f {
    let own = textureLoad(picture, here, 0);
    if (own.a > ${NOTHING * 2}) { return own; }
    let last = vec2i(textureDimensions(picture)) - 1;
    for (var ring = 1; ring <= 8; ring++) {
      var sum = vec4f(0.0);
      for (var x = -1; x <= 1; x++) {
        for (var y = -1; y <= 1; y++) {
          let beside = textureLoad(picture, clamp(here + vec2i(x, y) * ring, vec2i(0), last), 0);
          if (beside.a > ${NOTHING * 2}) { sum += vec4f(beside.rgb * beside.a, beside.a); }
        }
      }
      if (sum.a > 0.0) { return vec4f(sum.rgb / sum.a, own.a); }
    }
    return own;
  }
`);

/**
 * Lets the colors of the parts run on a little around them. The denoiser mixes a bit of what is beside
 * an edge into it, and without this it would be black.
 */
export function makeSpreader(renderer: WebGPURenderer) {
  const empty = pictureOf();
  const [from, into] = [texture(empty.texture), pictureOf()];
  // The types don't know that a function can take a picture.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const quad = makeQuad(renderer, spread(from, here) as unknown as Node<"vec4">);
  return {
    spread(picture: Texture, width: number, height: number) {
      into.setSize(width, height);
      from.value = picture;
      quad.draw(into);
      return into.texture;
    },
    dispose() {
      quad.dispose();
      into.dispose();
      empty.dispose();
    },
  };
}

/** The same picture with its coverage in place of its colors, for the denoiser. */
export function makeCoverage(renderer: WebGPURenderer) {
  const empty = pictureOf();
  const [from, into] = [textureLoad(empty.texture, here), pictureOf()];
  const quad = makeQuad(renderer, vec4(from.aaa, 1));
  return {
    of(picture: Texture, width: number, height: number) {
      into.setSize(width, height);
      from.value = picture;
      quad.draw(into);
      return into.texture;
    },
    dispose() {
      quad.dispose();
      into.dispose();
      empty.dispose();
    },
  };
}

/** What can change about a picture without rendering it again. */
export interface Finish {
  /** The color behind the parts, as written for a screen. */
  background: string;
  /** How many times the light of the parts is doubled. Below 0, it is halved. */
  exposure: number;
}

/** What a picture is put together from. */
export interface Layers {
  /** The samples: the light of the parts, and how much of a pixel they cover. */
  samples: Texture;
  /** The same light without grain. */
  clean?: Texture | null;
  /** How much they cover, without grain. Only clear parts need that. */
  cover?: Texture | null;
}

/** Keeps the layers of the picture that shows, and puts them over a color. */
export function makeComposer(renderer: WebGPURenderer, { width, height, parts: shown }: Subject) {
  const hasClear = shown.some(({ look }) => look.opacity < 1);
  // One for each layer. Two that start with the same picture would stay one in the program for the
  // graphics chip, and then the clean colors count as how much the parts cover.
  const empty = [pictureOf(), pictureOf(), pictureOf()] as const;
  const [parts, ground] = [pictureOf(width, height), pictureOf()];

  const [samples, clean, cover] = empty.map((none) => textureLoad(none.texture, here));
  const [isClean, hasCover] = [uniform(0), uniform(0)];
  const covered = samples!.a.sub(NOTHING).div(1 - NOTHING);
  const keeper = makeQuad(
    renderer,
    vec4(
      mix(samples!.rgb, clean!.rgb, isClean),
      // 0 stays what has no sample yet.
      samples!.a.equal(0).select(0, mix(covered, cover!.r, hasCover).clamp(NOTHING, 1)),
    ),
  );

  const behind = uniform(new Color());
  const brighter = uniform(1);
  const hasGround = uniform(0);
  const part = textureLoad(parts.texture, here);
  // It can have fewer pixels. Where the ground ends, nothing is darker.
  const below = texture(ground.texture, screenUV);
  const shadow = mix(
    vec3(1),
    filmic(below.rgb).mul(GROUND_BRIGHTER).clamp(0, 1),
    below.a.mul(hasGround),
  );
  const over = part.a.lessThanEqual(NOTHING).select(float(0), part.a);
  const [far, near] = [shadow.mul(behind), filmic(part.rgb.mul(brighter))];
  // A clear part covers as much as in the 3D view, which mixes colors as written for a screen.
  const isMixedOnScreen = uniform(hasClear ? 1 : 0);
  const mixed = mix(
    onScreen(mix(far, near, over)),
    mix(onScreen(far), onScreen(near), over),
    isMixedOnScreen,
  );
  const painter = makeQuad(renderer, vec4(mixed, part.a.equal(0).select(0, 1)));

  function put(layers: Layers, into: RenderTarget) {
    samples!.value = layers.samples;
    clean!.value = layers.clean ?? empty[1].texture;
    cover!.value = layers.cover ?? empty[2].texture;
    isClean.value = layers.clean ? 1 : 0;
    hasCover.value = layers.cover ? 1 : 0;
    keeper.draw(into);
  }

  return {
    keep: (layers: Layers) => put(layers, parts),
    /** The light on the ground. Without it, there is no shadow. */
    keepGround(layers: Layers, { width: across, height: down }: RenderTarget) {
      ground.setSize(across, down);
      hasGround.value = 1;
      put(layers, ground);
    },
    /** Puts it on the canvas. */
    paint({ background, exposure }: Finish) {
      behind.value.copy(linear(background));
      brighter.value = 2 ** exposure;
      painter.draw(null);
    },
    dispose() {
      keeper.dispose();
      painter.dispose();
      for (const each of [parts, ground, ...empty]) each.dispose();
    },
  };
}
