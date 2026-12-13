/**
 * Words and ideas for the party games. Things that are fun to draw and quick to recognise,
 * grouped so the impostor gets a fair hint (the category) without the word.
 */
export const WORD_CATEGORIES = {
  Animals: [
    "cat",
    "dog",
    "elephant",
    "giraffe",
    "penguin",
    "octopus",
    "snail",
    "turtle",
    "rabbit",
    "owl",
    "shark",
    "crab",
    "frog",
    "camel",
    "kangaroo",
    "bee",
    "butterfly",
    "spider",
    "snake",
    "horse",
    "duck",
    "whale",
    "lion",
    "monkey",
    "flamingo",
    "hedgehog",
    "bat",
    "jellyfish",
    "zebra",
    "parrot",
  ],
  Food: [
    "pizza",
    "banana",
    "ice cream",
    "burger",
    "sushi",
    "carrot",
    "cake",
    "donut",
    "taco",
    "watermelon",
    "cheese",
    "egg",
    "popcorn",
    "pineapple",
    "noodles",
    "cookie",
    "apple",
    "sandwich",
    "hot dog",
    "pancakes",
    "grapes",
    "mushroom",
    "dumpling",
    "lemon",
    "cupcake",
  ],
  Things: [
    "umbrella",
    "guitar",
    "lamp",
    "clock",
    "scissors",
    "key",
    "glasses",
    "backpack",
    "bicycle",
    "camera",
    "candle",
    "chair",
    "crown",
    "kite",
    "ladder",
    "balloon",
    "phone",
    "rocket",
    "toothbrush",
    "trophy",
    "anchor",
    "hammer",
    "headphones",
    "magnet",
    "mirror",
    "pencil",
    "suitcase",
    "teapot",
    "telescope",
    "light bulb",
  ],
  Places: [
    "beach",
    "castle",
    "volcano",
    "island",
    "desert",
    "forest",
    "city",
    "farm",
    "lighthouse",
    "mountain",
    "playground",
    "library",
    "airport",
    "zoo",
    "cave",
    "bridge",
    "space station",
    "igloo",
    "waterfall",
    "campsite",
  ],
  Nature: [
    "rainbow",
    "tornado",
    "snowman",
    "cactus",
    "sunflower",
    "moon",
    "lightning",
    "cloud",
    "tree",
    "leaf",
    "wave",
    "star",
    "flower",
    "mushroom ring",
    "comet",
  ],
  Actions: [
    "sleeping",
    "dancing",
    "swimming",
    "jumping",
    "fishing",
    "cooking",
    "reading",
    "singing",
    "skating",
    "climbing",
    "sneezing",
    "juggling",
    "painting",
    "flying",
    "running late",
  ],
  Characters: [
    "robot",
    "pirate",
    "wizard",
    "astronaut",
    "ghost",
    "alien",
    "dragon",
    "knight",
    "mermaid",
    "superhero",
    "ninja",
    "vampire",
    "chef",
    "clown",
    "detective",
  ],
} as const;

export type WordCategory = keyof typeof WORD_CATEGORIES;

/** Draw Battle themes: a little more to work with than one word. */
export const BATTLE_THEMES = [
  "a cat on a skateboard",
  "your dream house",
  "a monster under the bed",
  "breakfast in space",
  "a dragon at the dentist",
  "the best pizza ever",
  "a robot learning to dance",
  "an underwater city",
  "a very tired superhero",
  "a castle made of candy",
  "your favourite animal as a king",
  "a rainy day in the city",
  "a snowman on holiday",
  "a treehouse",
  "a pirate ship in a bathtub",
  "the moon having a picnic",
  "a haunted house",
  "a garden on Mars",
  "a giant sandwich",
  "a penguin in the desert",
  "a magical forest",
  "a bus full of animals",
  "a volcano that erupts ice cream",
  "the coolest car",
  "a wizard's kitchen",
  "a sleepy owl",
  "a jungle concert",
  "an alien's first day at school",
  "a hot air balloon race",
  "a lighthouse in a storm",
] as const;

/** Telephone: "Give me an idea" for the first sentence. */
export const TELEPHONE_IDEAS = [
  "A giraffe trying to tie its shoes",
  "Grandma wins a skateboard contest",
  "A shark afraid of water",
  "The sun forgot to wake up",
  "A cat ordering pizza on the phone",
  "Two snowmen at the beach",
  "A robot falling in love with a toaster",
  "A wizard stuck in traffic",
  "An octopus playing the drums",
  "The moon is made of cheese after all",
  "A dog teaching a math class",
  "Aliens visiting a farm",
  "A banana running a marathon",
  "A knight scared of a tiny mouse",
  "A volcano with a cold",
  "Penguins having a dance party",
  "A ghost who loves sunbathing",
  "A tree growing upside down",
  "The world's slowest race car",
  "A dinosaur at a birthday party",
] as const;

/** Lower case, single spaces, no punctuation: how guesses are compared. */
export function normalizeWord(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when a guess names the word (case, spaces, punctuation and a plural "s" ignored). */
export function guessMatches(guess: string, word: string): boolean {
  const g = normalizeWord(guess);
  const w = normalizeWord(word);
  if (!g || !w) return false;
  const bare = (x: string) => x.replace(/s$/, "");
  return g === w || bare(g) === bare(w) || g.replace(/ /g, "") === w.replace(/ /g, "");
}

/** A random index below `n` (crypto when available: the server picks secrets with it). */
export function randomIndex(n: number): number {
  if (n <= 1) return 0;
  const c = globalThis.crypto;
  if (c?.getRandomValues) {
    const buf = new Uint32Array(1);
    c.getRandomValues(buf);
    return buf[0] % n;
  }
  return Math.floor(Math.random() * n);
}

export function pick<T>(list: readonly T[]): T {
  return list[randomIndex(list.length)];
}

/** A random word and its category. */
export function pickWord(): { word: string; category: WordCategory } {
  const cats = Object.keys(WORD_CATEGORIES) as WordCategory[];
  const category = pick(cats);
  return { word: pick(WORD_CATEGORIES[category]), category };
}

/** A shuffled copy (Fisher–Yates). */
export function shuffled<T>(list: readonly T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
