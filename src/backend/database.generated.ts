export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: {
      categories: {
        Row: {
          icon: string;
          id: string;
          key: string | null;
          name: string | null;
          reserve_id: string;
          sort_order: number;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          icon: string;
          id?: string;
          key?: string | null;
          name?: string | null;
          reserve_id: string;
          sort_order: number;
          updated_at?: string;
        };
        Update: {
          icon?: string;
          id?: string;
          key?: string | null;
          name?: string | null;
          reserve_id?: string;
          sort_order?: number;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'categories_reserve_id_fkey';
            columns: ['reserve_id'];
            isOneToOne: false;
            referencedRelation: 'reserves';
            referencedColumns: ['id'];
          },
        ];
      };
      product_barcodes: {
        Row: {
          barcode: string;
          created_at: string;
          product_id: string;
          reserve_id: string;
        };
        ComputedFields: never;
        Insert: {
          barcode: string;
          created_at?: string;
          product_id: string;
          reserve_id: string;
        };
        Update: {
          barcode?: string;
          created_at?: string;
          product_id?: string;
          reserve_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'product_barcodes_reserve_id_product_id_fkey';
            columns: ['reserve_id', 'product_id'];
            isOneToOne: false;
            referencedRelation: 'products';
            referencedColumns: ['reserve_id', 'id'];
          },
        ];
      };
      product_stock: {
        Row: {
          minimum: number | null;
          product_id: string;
          quantity: number;
          reserve_id: string;
          target: number | null;
          updated_at: string;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          minimum?: number | null;
          product_id: string;
          quantity?: number;
          reserve_id: string;
          target?: number | null;
          updated_at?: string;
          version?: number;
        };
        Update: {
          minimum?: number | null;
          product_id?: string;
          quantity?: number;
          reserve_id?: string;
          target?: number | null;
          updated_at?: string;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: 'product_stock_reserve_id_product_id_fkey';
            columns: ['reserve_id', 'product_id'];
            isOneToOne: false;
            referencedRelation: 'products';
            referencedColumns: ['reserve_id', 'id'];
          },
        ];
      };
      products: {
        Row: {
          barcode: string | null;
          brand: string | null;
          category_id: string | null;
          id: string;
          incomplete_since: string | null;
          name: string | null;
          off_barcode: string | null;
          off_image_url: string | null;
          photo_path: string | null;
          photo_version: number;
          reserve_id: string;
          size: number | null;
          unit: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          barcode?: string | null;
          brand?: string | null;
          category_id?: string | null;
          id?: string;
          incomplete_since?: string | null;
          name?: string | null;
          off_barcode?: string | null;
          off_image_url?: string | null;
          photo_path?: string | null;
          photo_version?: number;
          reserve_id: string;
          size?: number | null;
          unit?: string | null;
          updated_at?: string;
        };
        Update: {
          barcode?: string | null;
          brand?: string | null;
          category_id?: string | null;
          id?: string;
          incomplete_since?: string | null;
          name?: string | null;
          off_barcode?: string | null;
          off_image_url?: string | null;
          photo_path?: string | null;
          photo_version?: number;
          reserve_id?: string;
          size?: number | null;
          unit?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'products_category';
            columns: ['reserve_id', 'category_id'];
            isOneToOne: false;
            referencedRelation: 'categories';
            referencedColumns: ['reserve_id', 'id'];
          },
          {
            foreignKeyName: 'products_reserve_id_fkey';
            columns: ['reserve_id'];
            isOneToOne: false;
            referencedRelation: 'reserves';
            referencedColumns: ['id'];
          },
        ];
      };
      reserve_members: {
        Row: {
          display_name: string | null;
          joined_at: string;
          reserve_id: string;
          role: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          display_name?: string | null;
          joined_at?: string;
          reserve_id: string;
          role: string;
          user_id: string;
        };
        Update: {
          display_name?: string | null;
          joined_at?: string;
          reserve_id?: string;
          role?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'reserve_members_reserve_id_fkey';
            columns: ['reserve_id'];
            isOneToOne: false;
            referencedRelation: 'reserves';
            referencedColumns: ['id'];
          },
        ];
      };
      reserves: {
        Row: {
          created_at: string;
          id: string;
          name: string;
          owner_id: string;
          revision: number;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          name: string;
          owner_id: string;
          revision?: number;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          name?: string;
          owner_id?: string;
          revision?: number;
          updated_at?: string;
        };
        Relationships: [];
      };
      shopping_items: {
        Row: {
          category_id: string | null;
          checked: boolean;
          created_at: string;
          created_by: string | null;
          id: string;
          name: string;
          product_id: string | null;
          quantity: number;
          reserve_id: string;
          updated_at: string;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          category_id?: string | null;
          checked?: boolean;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          name: string;
          product_id?: string | null;
          quantity: number;
          reserve_id: string;
          updated_at?: string;
          version?: number;
        };
        Update: {
          category_id?: string | null;
          checked?: boolean;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          name?: string;
          product_id?: string | null;
          quantity?: number;
          reserve_id?: string;
          updated_at?: string;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: 'shopping_items_category';
            columns: ['reserve_id', 'category_id'];
            isOneToOne: false;
            referencedRelation: 'categories';
            referencedColumns: ['reserve_id', 'id'];
          },
          {
            foreignKeyName: 'shopping_items_reserve_id_fkey';
            columns: ['reserve_id'];
            isOneToOne: false;
            referencedRelation: 'reserves';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'shopping_items_reserve_id_product_id_fkey';
            columns: ['reserve_id', 'product_id'];
            isOneToOne: false;
            referencedRelation: 'products';
            referencedColumns: ['reserve_id', 'id'];
          },
        ];
      };
      shopping_marks: {
        Row: {
          checked: boolean;
          dismissed: boolean;
          product_id: string;
          quantity_offset: number;
          reserve_id: string;
          updated_at: string;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          checked?: boolean;
          dismissed?: boolean;
          product_id: string;
          quantity_offset?: number;
          reserve_id: string;
          updated_at?: string;
          version?: number;
        };
        Update: {
          checked?: boolean;
          dismissed?: boolean;
          product_id?: string;
          quantity_offset?: number;
          reserve_id?: string;
          updated_at?: string;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: 'shopping_marks_reserve_id_product_id_fkey';
            columns: ['reserve_id', 'product_id'];
            isOneToOne: false;
            referencedRelation: 'products';
            referencedColumns: ['reserve_id', 'id'];
          },
        ];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      claim_product_lookup: { Args: { p_cooldown_seconds?: number }; Returns: boolean };
      claim_product_lookup_slot: { Args: { p_cooldown_seconds?: number }; Returns: Json };
      create_reserve: { Args: { p_name: string; p_request_id: string }; Returns: Json };
      get_reserve_revision: { Args: { p_reserve_id: string }; Returns: number };
      get_reserve_snapshot: { Args: { p_reserve_id: string }; Returns: Json };
      mutate_reserve: {
        Args: { p_action: string; p_payload: Json; p_request_id: string; p_reserve_id: string };
        Returns: Json;
      };
      read_product_photo: {
        Args: { p_path: string; p_product_id: string; p_reserve_id: string };
        Returns: Json;
      };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, 'public'>];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    ? (DefaultSchema['Tables'] & DefaultSchema['Views'])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema['Tables'] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema['Tables'] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    keyof DefaultSchema['Enums'] | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums']
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums'][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema['Enums']
    ? DefaultSchema['Enums'][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    keyof DefaultSchema['CompositeTypes'] | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes']
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes'][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema['CompositeTypes']
    ? DefaultSchema['CompositeTypes'][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  public: {
    Enums: {},
  },
} as const;
