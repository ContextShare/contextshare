# Artifacts

Open **Components → Artifacts** or go to `/artifacts`. Choose **All
attachments** or a session folder. Type part of a filename or session
title and use **Search files**. Choose a file to see its message number,
type, size, stored path, and preview where supported. **Download** saves
a copy. **Open session** takes you to the recording.

The explorer shows 20 references at a time. Session folders page separately.
You can sort by newest, name or largest first. Use **Refresh files** after
receiving new media. See [session files](../session-files.md) for the
separate recording import and export workflow.

## Read the storage map

Open **Storage map** below the totals. Each file belongs to a message
in a session that you can view. Archived sessions are omitted. Counts
cover all visible attachments before the filters.

| Field | Meaning |
| --- | --- |
| Attachment references | Each link from a message counts once, including its logical file size. |
| Stored objects | Distinct SHA-256 hashes among those links. Several references can use one stored object. |
| Container directory | The application’s configured storage path. With the stack this is `/app/blobs`. |
| Container mount | An exact entry for the directory in the runtime’s Linux mount list. When unavailable the check says **Unverified**. |
| Configured host directory | For signed-in administrators, the configured bind source from `PCP_BLOB_HOST_DIR`. |
| Shared filesystem | Capacity and available bytes on the mounted filesystem for administrators. This includes other uses of the disk. |

The first two hexadecimal characters of the SHA-256 hash form the
directory. The complete hash is the stored filename. A name in the
explorer is a display name. The [listing API](../protocol-components.md#file-explorer)
has no host path input and the existing content endpoint checks session
access for every download. The attachment store is immutable. Changes to a
downloaded copy leave the shared object and its references intact.

A missing mount, an unavailable file or a mismatch between expected and
configured storage calls for an operator check before writes or deployment.
Check the live bind source against the stack’s directory settings and
the [backup and restore procedure](../deployment-docker-compose.md).
The map never lists unrelated files or database contents.
