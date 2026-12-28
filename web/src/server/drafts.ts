/** The name of the one draft there is, or of an empty one. The server says which that is. */
export const DRAFT = "draft:";

/** Whether this names a draft: a file that isn't saved yet, and is only in the server's memory. */
export const isDraft = (name: string | null) => name?.startsWith(DRAFT) ?? false;
