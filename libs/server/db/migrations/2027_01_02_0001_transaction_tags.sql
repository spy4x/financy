-- #13: the link between an entry and one of its household's tags, as `note_tags` links a note
-- (migration 2026_10_27_0001_tags.sql). Deleting a tag removes its links and never touches the
-- entries, so a tag's delete changes no entry's version or change sequence. An entry in the trash
-- keeps its links, and a restore shows them again; the purge of the trash takes them with the
-- entry. The tag being in the entry's household is kept by the repository, not by the database.
CREATE TABLE transaction_tags (
    transaction_id UUID NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    tag_id UUID NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (transaction_id, tag_id)
);

-- A tag's delete and a group move find a tag's links through it.
CREATE INDEX idx_transaction_tags_tag ON transaction_tags (tag_id);
