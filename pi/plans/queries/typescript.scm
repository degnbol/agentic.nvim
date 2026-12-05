; Definitions in addition to the upstream tags queries, which do not have
; type aliases, enums, namespaces or class fields.

(type_alias_declaration
  name: (type_identifier) @name) @definition.type

(enum_declaration
  name: (identifier) @name) @definition.enum

(internal_module
  name: (identifier) @name) @definition.module

(public_field_definition
  name: (property_identifier) @name) @definition.field
