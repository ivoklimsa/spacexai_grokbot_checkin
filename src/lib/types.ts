export type Bot = {
  id: string;
  name: string;
  avatar: string;
  createdAt: number;
};

export type SpawnEvent = {
  type: "spawn";
  bot: Bot;
};

export type UpdateEvent = {
  type: "update";
  bot: Bot;
};

export type DeleteEvent = {
  type: "delete";
  id: string;
};

export type ResetEvent = {
  type: "reset";
};

export type StreamEvent = SpawnEvent | UpdateEvent | DeleteEvent | ResetEvent;

export type Project = {
  id: string;
  projectName: string;
  participant?: string;
  githubUrl?: string;
  webUrl?: string;
  createdAt: string;
};
