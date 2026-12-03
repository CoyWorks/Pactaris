import type {Template} from './index.js';

/**
 * Curated first-party templates, English. Each template holds one kind of content. Applying one copies the chosen
 * items into the dynamic as independent drafts (see docs/TEMPLATES.md). Change an item by publishing a new
 * template version; already applied copies never change.
 */
export const templatesEn: readonly Template[] = [
  {
    id: 'everyday-protocol',
    version: 1,
    kind: 'rules',
    name: 'Everyday D/s protocol',
    summary: 'Small daily habits of address, contact and honesty for a long-term dynamic.',
    guidance:
      'Rewrite every item in your own words before you publish it. A sub reads a published rule; reading or acknowledging it is not consent to anything.',
    items: [
      {
        kind: 'protocol',
        title: 'Morning greeting',
        body: 'Start each day with a short message to your Dom: a greeting, how you slept and one thing you plan to do today.',
      },
      {
        kind: 'protocol',
        title: 'Evening report',
        body: 'Before going to sleep, tell your Dom what you did today, what went well and whether you need anything from them.',
      },
      {
        kind: 'rule',
        title: 'Forms of address',
        body: 'Use the agreed name or title for your Dom when you are in private. Around other people, use their normal name unless you both agreed otherwise.',
      },
      {
        kind: 'rule',
        title: 'Ask before changing shared plans',
        body: 'Ask your Dom before you make plans that change time you agreed to spend together.',
      },
      {
        kind: 'rule',
        title: 'Honesty first',
        body: 'Always be honest about how you feel and what you did, also when it is inconvenient. Honesty is never punished.',
      },
    ],
  },
  {
    id: 'communication-checkins',
    version: 1,
    kind: 'rules',
    name: 'Communication and check-ins',
    summary: 'Regular check-ins, a colour system and aftercare, so the dynamic keeps fitting both of you.',
    guidance:
      'These texts describe how you talk about the dynamic. The pause and safeword controls in Pactaris always work, whatever a rule says.',
    items: [
      {
        kind: 'protocol',
        title: 'Weekly check-in',
        body: 'Once a week, talk about the dynamic: what works, what does not, limits that changed and anything to adjust. Either of you can ask for a check-in sooner.',
      },
      {
        kind: 'rule',
        title: 'Colours',
        body: 'Green: all good, continue. Yellow: slow down or change something. Red: stop now. Anyone can use a colour at any time, and it is always respected.',
      },
      {
        kind: 'protocol',
        title: 'Aftercare',
        body: 'After an intense scene, take time for aftercare: water, something to eat, a blanket, and closeness or space, whatever each of you needs. Check in again the next day.',
      },
      {
        kind: 'rule',
        title: 'Speaking up',
        body: 'If a rule or task no longer fits, say so. Bringing it up is not disobedience.',
      },
    ],
  },
  {
    id: 'service-protocol',
    version: 1,
    kind: 'rules',
    name: 'Service protocol',
    summary: 'How a service-oriented sub starts the day, reports finished work and keeps track of preferences.',
    guidance: 'Adjust the details to your household and to what your Dom actually wants. Keep only what you will use.',
    items: [
      {
        kind: 'protocol',
        title: 'Before your own plans',
        body: 'Ask your Dom whether there is anything they need before you start on your own activities.',
      },
      {
        kind: 'protocol',
        title: 'Presenting finished work',
        body: 'When a task is done, tell your Dom, show the result when that makes sense and ask whether it meets their standard.',
      },
      {
        kind: 'rule',
        title: 'Shared spaces',
        body: 'Keep the shared spaces you agreed on tidy, to the standard your Dom set.',
      },
      {
        kind: 'rule',
        title: 'Preferences',
        body: 'Keep a private note of your Dom’s preferences, such as drinks, routines and small annoyances, and use it.',
      },
    ],
  },
  {
    id: 'daily-rituals',
    version: 1,
    kind: 'habits',
    name: 'Daily rituals',
    summary:
      'Three short daily habits that keep contact going: a morning message, an evening report and a gratitude note.',
    guidance: 'Keep the habits small and doable every day. Change the wording to the way you actually keep in touch.',
    items: [
      {
        title: 'Morning message',
        description: 'Send your Dom a good-morning message.',
        period: 'daily',
        mode: 'minimum',
        target: 1,
      },
      {
        title: 'Evening report',
        description: 'Send a short report of your day before you go to sleep.',
        period: 'daily',
        mode: 'minimum',
        target: 1,
      },
      {
        title: 'Gratitude note',
        description: 'Write down one thing you appreciate about your dynamic today.',
        period: 'daily',
        mode: 'minimum',
        target: 1,
      },
    ],
  },
  {
    id: 'self-care',
    version: 1,
    kind: 'habits',
    name: 'Self-care',
    summary: 'Water, movement, rest and fewer snacks: care habits a Dom can set and follow.',
    guidance: 'Pick goals that are realistic for this person’s health and schedule, and change the numbers if needed.',
    items: [
      {
        title: 'Drink water',
        description: 'Count each glass of water.',
        period: 'daily',
        mode: 'minimum',
        target: 6,
      },
      {
        title: 'Move for 30 minutes',
        description: 'A walk, a workout or anything that gets you moving for at least half an hour.',
        period: 'weekly',
        mode: 'minimum',
        target: 3,
      },
      {
        title: 'Screen-free hour before bed',
        description: 'No phone or screens in the hour before you go to sleep.',
        period: 'weekly',
        mode: 'minimum',
        target: 5,
      },
      {
        title: 'Snacks',
        description: 'Count each snack or sweet; stay at or under the limit.',
        period: 'daily',
        mode: 'maximum',
        target: 1,
      },
    ],
  },
  {
    id: 'training',
    version: 1,
    kind: 'habits',
    name: 'Training',
    summary: 'Regular practice of posture, kneeling and a mantra, plus learning about the dynamic.',
    guidance:
      'Only use practices you both agreed on and that are physically comfortable. A blocked activity or a pause always stops outcomes.',
    items: [
      {
        title: 'Posture practice',
        description: 'Five minutes of the posture your Dom taught you.',
        period: 'daily',
        mode: 'minimum',
        target: 1,
      },
      {
        title: 'Kneeling practice',
        description: 'Practise the kneeling position you agreed on, for as long as is comfortable.',
        period: 'weekly',
        mode: 'minimum',
        target: 3,
      },
      {
        title: 'Mantra',
        description: 'Repeat the mantra your Dom chose, out loud or in writing.',
        period: 'daily',
        mode: 'minimum',
        target: 1,
      },
      {
        title: 'Learn something',
        description: 'Read or listen to something about D/s, kink or communication and share one takeaway.',
        period: 'weekly',
        mode: 'minimum',
        target: 1,
      },
    ],
  },
  {
    id: 'starter-rewards',
    version: 1,
    kind: 'catalog',
    name: 'Starter rewards',
    summary: 'Five rewards from small to special, with point prices to adjust.',
    guidance: 'Set prices that fit how many points a sub earns in a normal week, so rewards stay within reach.',
    items: [
      {
        kind: 'reward',
        title: 'Choose tonight’s film',
        description: '',
        points: 20,
      },
      {
        kind: 'reward',
        title: 'Favourite treat',
        description: 'A snack or drink of your choice.',
        points: 30,
      },
      {
        kind: 'reward',
        title: 'An extra hour of free time',
        description: 'One hour without tasks, to spend however you like.',
        points: 50,
      },
      {
        kind: 'reward',
        title: 'Plan our next date',
        description: 'You choose what we do on the next date.',
        points: 80,
      },
      {
        kind: 'reward',
        title: 'A scene of your choice',
        description: 'Within both your limits and agreed in advance.',
        points: 150,
      },
    ],
  },
  {
    id: 'everyday-privileges',
    version: 1,
    kind: 'catalog',
    name: 'Everyday privileges',
    summary: 'Ordinary privileges a sub can earn, for dynamics that run through daily life.',
    guidance: 'Only offer privileges you are happy to give. Adjust the prices to how often you want them earned.',
    items: [
      {
        kind: 'reward',
        title: 'Sleep in',
        description: 'Sleep in on a day off.',
        points: 60,
      },
      {
        kind: 'reward',
        title: 'Skip one chore',
        description: 'Skip one agreed chore once.',
        points: 40,
      },
      {
        kind: 'reward',
        title: 'Choose dinner',
        description: '',
        points: 30,
      },
      {
        kind: 'reward',
        title: 'A massage',
        description: 'Twenty minutes, your choice of where.',
        points: 70,
      },
    ],
  },
  {
    id: 'starter-punishments',
    version: 1,
    kind: 'catalog',
    name: 'Starter punishments',
    summary: 'Mild, reflective consequences to pick from when a rule is broken.',
    guidance: 'Only use punishments you both agreed on. A sub who blocked consequences, or a pause, always stops them.',
    items: [
      {
        kind: 'consequence',
        title: 'Writing lines',
        description: 'Write a sentence your Dom chooses a set number of times, by hand.',
        points: 0,
      },
      {
        kind: 'consequence',
        title: 'Corner time',
        description: 'Stand or kneel in a corner for an agreed time and think about what happened.',
        points: 0,
      },
      {
        kind: 'consequence',
        title: 'Early bedtime',
        description: 'Go to bed an agreed time earlier tonight.',
        points: 0,
      },
      {
        kind: 'consequence',
        title: 'Lose a privilege for a day',
        description: 'Your Dom pauses one agreed privilege for a day.',
        points: 0,
      },
      {
        kind: 'consequence',
        title: 'Written reflection',
        description: 'Write half a page about what happened and what you will do differently.',
        points: 0,
      },
    ],
  },
];
