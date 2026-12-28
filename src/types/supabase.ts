export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      account_balance_snapshots: {
        Row: {
          account_id: string
          created_at: string
          difference: number | null
          id: string
          notes: string | null
          period_label: string | null
          real_balance: number
          real_balance_native: number | null
          snapshot_date: string
          system_balance: number | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          account_id: string
          created_at?: string
          difference?: never
          id?: string
          notes?: string | null
          period_label?: string | null
          real_balance: number
          real_balance_native?: number | null
          snapshot_date: string
          system_balance?: number | null
          user_id?: string | null
        }
        Update: {
          account_id?: string
          created_at?: string
          difference?: never
          id?: string
          notes?: string | null
          period_label?: string | null
          real_balance?: number
          real_balance_native?: number | null
          snapshot_date?: string
          system_balance?: number | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "account_balance_snapshots_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "financial_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      account_positions: {
        Row: {
          account_id: string
          avg_cost_usd: number | null
          id: string
          market_value_usd: number
          portfolio_model_category: string | null
          quantity: number
          symbol: string
          unrealized_pl_usd: number | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          account_id: string
          avg_cost_usd?: number | null
          id?: string
          market_value_usd?: number
          portfolio_model_category?: string | null
          quantity?: number
          symbol: string
          unrealized_pl_usd?: number | null
          updated_at?: string
          user_id: string
        }
        Update: {
          account_id?: string
          avg_cost_usd?: number | null
          id?: string
          market_value_usd?: number
          portfolio_model_category?: string | null
          quantity?: number
          symbol?: string
          unrealized_pl_usd?: number | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "account_positions_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "financial_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      account_wallets: {
        Row: {
          account_id: string
          address: string
          created_at: string
          id: string
          label: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          account_id: string
          address: string
          created_at?: string
          id?: string
          label?: string | null
          user_id: string
        }
        Update: {
          account_id?: string
          address?: string
          created_at?: string
          id?: string
          label?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "account_wallets_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "financial_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      accounts: {
        Row: {
          created_at: string
          currency_code: string
          id: string
          is_active: boolean
          name: string
          notes: string | null
          source_code: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          currency_code: string
          id?: string
          is_active?: boolean
          name: string
          notes?: string | null
          source_code?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          currency_code?: string
          id?: string
          is_active?: boolean
          name?: string
          notes?: string | null
          source_code?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "accounts_currency_code_fkey"
            columns: ["currency_code"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "accounts_source_code_fkey"
            columns: ["source_code"]
            isOneToOne: false
            referencedRelation: "payment_sources"
            referencedColumns: ["code"]
          },
        ]
      }
      aguinaldo_allocation_items: {
        Row: {
          allocation_id: string
          amount: number
          created_at: string
          currency_code: string
          description: string
          executed: boolean
          id: string
          item_date: string
          linked_transaction_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          allocation_id: string
          amount: number
          created_at?: string
          currency_code?: string
          description: string
          executed?: boolean
          id?: string
          item_date?: string
          linked_transaction_id?: string | null
          user_id: string
        }
        Update: {
          allocation_id?: string
          amount?: number
          created_at?: string
          currency_code?: string
          description?: string
          executed?: boolean
          id?: string
          item_date?: string
          linked_transaction_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "aguinaldo_allocation_items_allocation_id_fkey"
            columns: ["allocation_id"]
            isOneToOne: false
            referencedRelation: "aguinaldo_allocations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "aguinaldo_allocation_items_linked_transaction_id_fkey"
            columns: ["linked_transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      aguinaldo_allocations: {
        Row: {
          amount: number
          category_code: string | null
          created_at: string
          currency_code: string
          envelope_id: string | null
          group_name: string | null
          id: string
          is_done: boolean
          label: string
          real_amount: number | null
          sort_order: number
          updated_at: string
          user_id: string
          year: number
        }
        ComputedFields: never
        Insert: {
          amount?: number
          category_code?: string | null
          created_at?: string
          currency_code?: string
          envelope_id?: string | null
          group_name?: string | null
          id?: string
          is_done?: boolean
          label: string
          real_amount?: number | null
          sort_order?: number
          updated_at?: string
          user_id: string
          year: number
        }
        Update: {
          amount?: number
          category_code?: string | null
          created_at?: string
          currency_code?: string
          envelope_id?: string | null
          group_name?: string | null
          id?: string
          is_done?: boolean
          label?: string
          real_amount?: number | null
          sort_order?: number
          updated_at?: string
          user_id?: string
          year?: number
        }
        Relationships: [
          {
            foreignKeyName: "aguinaldo_allocations_envelope_id_fkey"
            columns: ["envelope_id"]
            isOneToOne: false
            referencedRelation: "savings_envelopes"
            referencedColumns: ["id"]
          },
        ]
      }
      aguinaldo_gross_salary: {
        Row: {
          created_at: string
          gross_amount: number
          id: string
          notes: string | null
          pay_date: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          gross_amount: number
          id?: string
          notes?: string | null
          pay_date: string
          user_id: string
        }
        Update: {
          created_at?: string
          gross_amount?: number
          id?: string
          notes?: string | null
          pay_date?: string
          user_id?: string
        }
        Relationships: []
      }
      asset_value_history: {
        Row: {
          asset_id: string
          created_at: string
          id: string
          notes: string | null
          snapshot_date: string
          user_id: string
          value_crc: number
        }
        ComputedFields: never
        Insert: {
          asset_id: string
          created_at?: string
          id?: string
          notes?: string | null
          snapshot_date: string
          user_id: string
          value_crc: number
        }
        Update: {
          asset_id?: string
          created_at?: string
          id?: string
          notes?: string | null
          snapshot_date?: string
          user_id?: string
          value_crc?: number
        }
        Relationships: [
          {
            foreignKeyName: "asset_value_history_asset_id_fkey"
            columns: ["asset_id"]
            isOneToOne: false
            referencedRelation: "assets"
            referencedColumns: ["id"]
          },
        ]
      }
      assets: {
        Row: {
          as_of_date: string
          asset_type: string
          created_at: string
          id: string
          is_active: boolean
          is_investable: boolean
          is_rental: boolean
          loan_id: string | null
          name: string
          notes: string | null
          portfolio_model_category: string | null
          purchase_date: string | null
          purchase_price_crc: number | null
          purchase_price_usd: number | null
          sort_order: number
          updated_at: string
          user_id: string
          value_crc: number
          value_usd: number | null
        }
        ComputedFields: never
        Insert: {
          as_of_date: string
          asset_type: string
          created_at?: string
          id?: string
          is_active?: boolean
          is_investable?: boolean
          is_rental?: boolean
          loan_id?: string | null
          name: string
          notes?: string | null
          portfolio_model_category?: string | null
          purchase_date?: string | null
          purchase_price_crc?: number | null
          purchase_price_usd?: number | null
          sort_order?: number
          updated_at?: string
          user_id: string
          value_crc: number
          value_usd?: number | null
        }
        Update: {
          as_of_date?: string
          asset_type?: string
          created_at?: string
          id?: string
          is_active?: boolean
          is_investable?: boolean
          is_rental?: boolean
          loan_id?: string | null
          name?: string
          notes?: string | null
          portfolio_model_category?: string | null
          purchase_date?: string | null
          purchase_price_crc?: number | null
          purchase_price_usd?: number | null
          sort_order?: number
          updated_at?: string
          user_id?: string
          value_crc?: number
          value_usd?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "assets_loan_id_fkey"
            columns: ["loan_id"]
            isOneToOne: false
            referencedRelation: "loans"
            referencedColumns: ["id"]
          },
        ]
      }
      bonus_plan_items: {
        Row: {
          actual_amount: number | null
          bonus_plan_id: string
          category: string
          completion_pct: number | null
          created_at: string
          currency_code: string
          id: string
          is_completed: boolean
          item_name: string
          notes: string | null
          planned_amount: number
        }
        ComputedFields: never
        Insert: {
          actual_amount?: number | null
          bonus_plan_id: string
          category: string
          completion_pct?: never
          created_at?: string
          currency_code: string
          id?: string
          is_completed?: boolean
          item_name: string
          notes?: string | null
          planned_amount?: number
        }
        Update: {
          actual_amount?: number | null
          bonus_plan_id?: string
          category?: string
          completion_pct?: never
          created_at?: string
          currency_code?: string
          id?: string
          is_completed?: boolean
          item_name?: string
          notes?: string | null
          planned_amount?: number
        }
        Relationships: [
          {
            foreignKeyName: "bonus_plan_items_bonus_plan_id_fkey"
            columns: ["bonus_plan_id"]
            isOneToOne: false
            referencedRelation: "bonus_plans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bonus_plan_items_currency_code_fkey"
            columns: ["currency_code"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
        ]
      }
      bonus_plans: {
        Row: {
          actual_total: number | null
          bonus_type: string
          created_at: string
          currency_code: string
          exchange_rate_tc: number | null
          id: string
          notes: string | null
          planned_total: number | null
          status: string
          updated_at: string
          user_id: string
          year: number
        }
        ComputedFields: never
        Insert: {
          actual_total?: number | null
          bonus_type: string
          created_at?: string
          currency_code: string
          exchange_rate_tc?: number | null
          id?: string
          notes?: string | null
          planned_total?: number | null
          status?: string
          updated_at?: string
          user_id: string
          year: number
        }
        Update: {
          actual_total?: number | null
          bonus_type?: string
          created_at?: string
          currency_code?: string
          exchange_rate_tc?: number | null
          id?: string
          notes?: string | null
          planned_total?: number | null
          status?: string
          updated_at?: string
          user_id?: string
          year?: number
        }
        Relationships: [
          {
            foreignKeyName: "bonus_plans_currency_code_fkey"
            columns: ["currency_code"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
        ]
      }
      budget_lines: {
        Row: {
          actual_amount: number | null
          actual_currency: string | null
          budget_period_id: string
          category_code: string | null
          created_at: string
          id: string
          is_completed: boolean
          item_name: string | null
          notes: string | null
          planned_amount: number
          planned_currency: string
          q1_amount: number | null
          q2_amount: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          actual_amount?: number | null
          actual_currency?: string | null
          budget_period_id: string
          category_code?: string | null
          created_at?: string
          id?: string
          is_completed?: boolean
          item_name?: string | null
          notes?: string | null
          planned_amount?: number
          planned_currency: string
          q1_amount?: number | null
          q2_amount?: number | null
          updated_at?: string
        }
        Update: {
          actual_amount?: number | null
          actual_currency?: string | null
          budget_period_id?: string
          category_code?: string | null
          created_at?: string
          id?: string
          is_completed?: boolean
          item_name?: string | null
          notes?: string | null
          planned_amount?: number
          planned_currency?: string
          q1_amount?: number | null
          q2_amount?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "budget_lines_actual_currency_fkey"
            columns: ["actual_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "budget_lines_budget_period_id_fkey"
            columns: ["budget_period_id"]
            isOneToOne: false
            referencedRelation: "budget_periods"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "budget_lines_category_code_fkey"
            columns: ["category_code"]
            isOneToOne: false
            referencedRelation: "transaction_categories"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "budget_lines_planned_currency_fkey"
            columns: ["planned_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
        ]
      }
      budget_monthly_done: {
        Row: {
          category: string
          month: number
          q1_actual: number | null
          q1_done: boolean
          q2_actual: number | null
          q2_done: boolean
          user_id: string
          year: number
        }
        ComputedFields: never
        Insert: {
          category: string
          month: number
          q1_actual?: number | null
          q1_done?: boolean
          q2_actual?: number | null
          q2_done?: boolean
          user_id: string
          year: number
        }
        Update: {
          category?: string
          month?: number
          q1_actual?: number | null
          q1_done?: boolean
          q2_actual?: number | null
          q2_done?: boolean
          user_id?: string
          year?: number
        }
        Relationships: []
      }
      budget_periods: {
        Row: {
          created_at: string
          end_date: string
          exchange_rate_tc: number | null
          id: string
          name: string
          notes: string | null
          period_type: string
          start_date: string
          status: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          end_date: string
          exchange_rate_tc?: number | null
          id?: string
          name: string
          notes?: string | null
          period_type: string
          start_date: string
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          end_date?: string
          exchange_rate_tc?: number | null
          id?: string
          name?: string
          notes?: string | null
          period_type?: string
          start_date?: string
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      budgets: {
        Row: {
          auto_tx_account_id: string | null
          auto_tx_category_code: string | null
          budget_type: string
          category: string
          created_at: string
          effective_from: string
          envelope_id: string | null
          id: string
          is_active: boolean
          monthly_limit: number
          notes: string | null
          q1_amount: number | null
          q1_done: boolean
          q2_amount: number | null
          q2_done: boolean
          sort_order: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          auto_tx_account_id?: string | null
          auto_tx_category_code?: string | null
          budget_type?: string
          category: string
          created_at?: string
          effective_from?: string
          envelope_id?: string | null
          id?: string
          is_active?: boolean
          monthly_limit: number
          notes?: string | null
          q1_amount?: number | null
          q1_done?: boolean
          q2_amount?: number | null
          q2_done?: boolean
          sort_order?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          auto_tx_account_id?: string | null
          auto_tx_category_code?: string | null
          budget_type?: string
          category?: string
          created_at?: string
          effective_from?: string
          envelope_id?: string | null
          id?: string
          is_active?: boolean
          monthly_limit?: number
          notes?: string | null
          q1_amount?: number | null
          q1_done?: boolean
          q2_amount?: number | null
          q2_done?: boolean
          sort_order?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "budgets_auto_tx_account_id_fkey"
            columns: ["auto_tx_account_id"]
            isOneToOne: false
            referencedRelation: "financial_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "budgets_envelope_id_fkey"
            columns: ["envelope_id"]
            isOneToOne: false
            referencedRelation: "savings_envelopes"
            referencedColumns: ["id"]
          },
        ]
      }
      connected_email_accounts: {
        Row: {
          connected_at: string | null
          created_at: string | null
          email: string
          id: string
          last_synced_at: string | null
          provider: string
          refresh_token: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          connected_at?: string | null
          created_at?: string | null
          email: string
          id?: string
          last_synced_at?: string | null
          provider?: string
          refresh_token: string
          user_id: string
        }
        Update: {
          connected_at?: string | null
          created_at?: string | null
          email?: string
          id?: string
          last_synced_at?: string | null
          provider?: string
          refresh_token?: string
          user_id?: string
        }
        Relationships: []
      }
      credit_card_import_drafts: {
        Row: {
          account_id: string
          created_at: string
          id: string
          rows: NonNullable<Json>
          source: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          account_id: string
          created_at?: string
          id?: string
          rows: NonNullable<Json>
          source?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          account_id?: string
          created_at?: string
          id?: string
          rows?: NonNullable<Json>
          source?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "credit_card_import_drafts_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "financial_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      crypto_portfolio_links: {
        Row: {
          bucket_id: string
          created_at: string
          id: string
          is_active: boolean
          ownership_pct: number
          portfolio_id: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          bucket_id: string
          created_at?: string
          id?: string
          is_active?: boolean
          ownership_pct?: number
          portfolio_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          bucket_id?: string
          created_at?: string
          id?: string
          is_active?: boolean
          ownership_pct?: number
          portfolio_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "crypto_portfolio_links_bucket_id_fkey"
            columns: ["bucket_id"]
            isOneToOne: false
            referencedRelation: "user_investment_buckets"
            referencedColumns: ["id"]
          },
        ]
      }
      crypto_sell_plan_rungs: {
        Row: {
          created_at: string
          executed: boolean
          executed_at: string | null
          executed_price: number | null
          executed_qty: number | null
          id: string
          notes: string | null
          plan_id: string
          sell_pct: number | null
          sort_order: number
          trigger_type: string
          trigger_value: number | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          executed?: boolean
          executed_at?: string | null
          executed_price?: number | null
          executed_qty?: number | null
          id?: string
          notes?: string | null
          plan_id: string
          sell_pct?: number | null
          sort_order?: number
          trigger_type: string
          trigger_value?: number | null
          user_id: string
        }
        Update: {
          created_at?: string
          executed?: boolean
          executed_at?: string | null
          executed_price?: number | null
          executed_qty?: number | null
          id?: string
          notes?: string | null
          plan_id?: string
          sell_pct?: number | null
          sort_order?: number
          trigger_type?: string
          trigger_value?: number | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "crypto_sell_plan_rungs_plan_id_fkey"
            columns: ["plan_id"]
            isOneToOne: false
            referencedRelation: "crypto_sell_plans"
            referencedColumns: ["id"]
          },
        ]
      }
      crypto_sell_plans: {
        Row: {
          account_id: string
          created_at: string
          id: string
          is_active: boolean
          notes: string | null
          symbol: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          account_id: string
          created_at?: string
          id?: string
          is_active?: boolean
          notes?: string | null
          symbol: string
          updated_at?: string
          user_id: string
        }
        Update: {
          account_id?: string
          created_at?: string
          id?: string
          is_active?: boolean
          notes?: string | null
          symbol?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "crypto_sell_plans_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "financial_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      currencies: {
        Row: {
          code: string
          created_at: string
          is_active: boolean
          name: string
          symbol: string
        }
        ComputedFields: never
        Insert: {
          code: string
          created_at?: string
          is_active?: boolean
          name: string
          symbol: string
        }
        Update: {
          code?: string
          created_at?: string
          is_active?: boolean
          name?: string
          symbol?: string
        }
        Relationships: []
      }
      emergency_access: {
        Row: {
          created_at: string
          failed_attempts: number
          id: string
          locked_until: string | null
          pin_hash: string
          rotated_at: string
          token: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          failed_attempts?: number
          id?: string
          locked_until?: string | null
          pin_hash: string
          rotated_at?: string
          token: string
          user_id: string
        }
        Update: {
          created_at?: string
          failed_attempts?: number
          id?: string
          locked_until?: string | null
          pin_hash?: string
          rotated_at?: string
          token?: string
          user_id?: string
        }
        Relationships: []
      }
      emergency_access_log: {
        Row: {
          id: string
          occurred_at: string
          success: boolean
          user_agent: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          id?: string
          occurred_at?: string
          success: boolean
          user_agent?: string | null
          user_id: string
        }
        Update: {
          id?: string
          occurred_at?: string
          success?: boolean
          user_agent?: string | null
          user_id?: string
        }
        Relationships: []
      }
      emergency_asset_notes: {
        Row: {
          asset_id: string
          asset_kind: string
          group_key: string | null
          id: string
          instructions: string
          name: string | null
          subgroup_key: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          asset_id: string
          asset_kind: string
          group_key?: string | null
          id?: string
          instructions?: string
          name?: string | null
          subgroup_key?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          asset_id?: string
          asset_kind?: string
          group_key?: string | null
          id?: string
          instructions?: string
          name?: string | null
          subgroup_key?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      emergency_contacts: {
        Row: {
          created_at: string
          id: string
          name: string
          notes: string | null
          phone: string
          role: string
          sort_order: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          name: string
          notes?: string | null
          phone?: string
          role?: string
          sort_order?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          notes?: string | null
          phone?: string
          role?: string
          sort_order?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      emergency_sections: {
        Row: {
          body: string
          id: string
          section_key: string
          sort_order: number
          title: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          body?: string
          id?: string
          section_key: string
          sort_order?: number
          title?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          body?: string
          id?: string
          section_key?: string
          sort_order?: number
          title?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      envelope_movements: {
        Row: {
          amount: number
          created_at: string | null
          date: string
          envelope_id: string
          id: string
          movement_type: string
          notes: string | null
          self_loan_id: string | null
          self_loan_payment_id: string | null
          source_tx_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          created_at?: string | null
          date: string
          envelope_id: string
          id?: string
          movement_type: string
          notes?: string | null
          self_loan_id?: string | null
          self_loan_payment_id?: string | null
          source_tx_id?: string | null
          user_id: string
        }
        Update: {
          amount?: number
          created_at?: string | null
          date?: string
          envelope_id?: string
          id?: string
          movement_type?: string
          notes?: string | null
          self_loan_id?: string | null
          self_loan_payment_id?: string | null
          source_tx_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "envelope_movements_envelope_id_fkey"
            columns: ["envelope_id"]
            isOneToOne: false
            referencedRelation: "savings_envelopes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "envelope_movements_self_loan_id_fkey"
            columns: ["self_loan_id"]
            isOneToOne: false
            referencedRelation: "self_loans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "envelope_movements_self_loan_payment_id_fkey"
            columns: ["self_loan_payment_id"]
            isOneToOne: false
            referencedRelation: "self_loan_payments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "envelope_movements_source_tx_id_fkey"
            columns: ["source_tx_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      exchange_rates: {
        Row: {
          created_at: string
          from_currency: string
          id: string
          rate: number
          rate_date: string
          source: string | null
          to_currency: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          from_currency: string
          id?: string
          rate: number
          rate_date: string
          source?: string | null
          to_currency: string
        }
        Update: {
          created_at?: string
          from_currency?: string
          id?: string
          rate?: number
          rate_date?: string
          source?: string | null
          to_currency?: string
        }
        Relationships: [
          {
            foreignKeyName: "exchange_rates_from_currency_fkey"
            columns: ["from_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "exchange_rates_to_currency_fkey"
            columns: ["to_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
        ]
      }
      expense_trend_insights: {
        Row: {
          baseline_amount: number
          category_code: string
          current_amount: number
          detected_at: string
          direction: string
          dismissed_at: string | null
          id: string
          last_seen_at: string
          pct_change: number
          resolved_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          baseline_amount: number
          category_code: string
          current_amount: number
          detected_at?: string
          direction: string
          dismissed_at?: string | null
          id?: string
          last_seen_at?: string
          pct_change: number
          resolved_at?: string | null
          user_id: string
        }
        Update: {
          baseline_amount?: number
          category_code?: string
          current_amount?: number
          detected_at?: string
          direction?: string
          dismissed_at?: string | null
          id?: string
          last_seen_at?: string
          pct_change?: number
          resolved_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      financial_accounts: {
        Row: {
          account_type: string
          bank_name: string | null
          created_at: string
          currency_code: string
          custodio: string | null
          id: string
          is_active: boolean
          last4: string | null
          name: string
          notes: string | null
          statement_cutoff_day: number | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          account_type: string
          bank_name?: string | null
          created_at?: string
          currency_code: string
          custodio?: string | null
          id?: string
          is_active?: boolean
          last4?: string | null
          name: string
          notes?: string | null
          statement_cutoff_day?: number | null
          updated_at?: string
          user_id: string
        }
        Update: {
          account_type?: string
          bank_name?: string | null
          created_at?: string
          currency_code?: string
          custodio?: string | null
          id?: string
          is_active?: boolean
          last4?: string | null
          name?: string
          notes?: string | null
          statement_cutoff_day?: number | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "financial_accounts_currency_code_fkey"
            columns: ["currency_code"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
        ]
      }
      goal_checkins: {
        Row: {
          amount_crc: number
          checkin_date: string
          created_at: string
          goal_id: string
          id: string
          note: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount_crc: number
          checkin_date?: string
          created_at?: string
          goal_id: string
          id?: string
          note?: string | null
          user_id: string
        }
        Update: {
          amount_crc?: number
          checkin_date?: string
          created_at?: string
          goal_id?: string
          id?: string
          note?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "goal_checkins_goal_id_fkey"
            columns: ["goal_id"]
            isOneToOne: false
            referencedRelation: "goals"
            referencedColumns: ["id"]
          },
        ]
      }
      goals: {
        Row: {
          created_at: string
          expected_return: number | null
          goal_type: string
          id: string
          is_active: boolean
          linked_bucket_id: string | null
          linked_envelope_id: string | null
          linked_loan_id: string | null
          linked_total_source: string | null
          manual_current_amount_crc: number | null
          name: string
          reference_envelope_id: string | null
          serves: string | null
          sort_order: number
          target_amount_crc: number
          target_date: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          expected_return?: number | null
          goal_type: string
          id?: string
          is_active?: boolean
          linked_bucket_id?: string | null
          linked_envelope_id?: string | null
          linked_loan_id?: string | null
          linked_total_source?: string | null
          manual_current_amount_crc?: number | null
          name: string
          reference_envelope_id?: string | null
          serves?: string | null
          sort_order?: number
          target_amount_crc: number
          target_date?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          expected_return?: number | null
          goal_type?: string
          id?: string
          is_active?: boolean
          linked_bucket_id?: string | null
          linked_envelope_id?: string | null
          linked_loan_id?: string | null
          linked_total_source?: string | null
          manual_current_amount_crc?: number | null
          name?: string
          reference_envelope_id?: string | null
          serves?: string | null
          sort_order?: number
          target_amount_crc?: number
          target_date?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "goals_linked_bucket_id_fkey"
            columns: ["linked_bucket_id"]
            isOneToOne: false
            referencedRelation: "user_investment_buckets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "goals_linked_envelope_id_fkey"
            columns: ["linked_envelope_id"]
            isOneToOne: false
            referencedRelation: "savings_envelopes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "goals_linked_loan_id_fkey"
            columns: ["linked_loan_id"]
            isOneToOne: false
            referencedRelation: "loans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "goals_reference_envelope_id_fkey"
            columns: ["reference_envelope_id"]
            isOneToOne: false
            referencedRelation: "savings_envelopes"
            referencedColumns: ["id"]
          },
        ]
      }
      historical_exchange_rates_monthly: {
        Row: {
          month: string
          rate_crc_per_usd: number
          source: string
        }
        ComputedFields: never
        Insert: {
          month: string
          rate_crc_per_usd: number
          source?: string
        }
        Update: {
          month?: string
          rate_crc_per_usd?: number
          source?: string
        }
        Relationships: []
      }
      home_improvement_items: {
        Row: {
          completed_at: string | null
          created_at: string
          currency_code: string
          envelope_id: string | null
          estimated_amount: number | null
          id: string
          impact: number
          ledger_tx_id: string | null
          notes: string | null
          status: string
          title: string
          urgency: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          completed_at?: string | null
          created_at?: string
          currency_code?: string
          envelope_id?: string | null
          estimated_amount?: number | null
          id?: string
          impact?: number
          ledger_tx_id?: string | null
          notes?: string | null
          status?: string
          title: string
          urgency?: number
          user_id: string
        }
        Update: {
          completed_at?: string | null
          created_at?: string
          currency_code?: string
          envelope_id?: string | null
          estimated_amount?: number | null
          id?: string
          impact?: number
          ledger_tx_id?: string | null
          notes?: string | null
          status?: string
          title?: string
          urgency?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "home_improvement_items_envelope_id_fkey"
            columns: ["envelope_id"]
            isOneToOne: false
            referencedRelation: "savings_envelopes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "home_improvement_items_ledger_tx_id_fkey"
            columns: ["ledger_tx_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      home_improvement_rating_tokens: {
        Row: {
          created_at: string
          rater_name: string
          token: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          rater_name: string
          token?: string
          user_id: string
        }
        Update: {
          created_at?: string
          rater_name?: string
          token?: string
          user_id?: string
        }
        Relationships: []
      }
      home_improvement_ratings: {
        Row: {
          created_at: string
          id: string
          impact: number
          item_id: string
          rater_name: string
          updated_at: string
          urgency: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          impact: number
          item_id: string
          rater_name: string
          updated_at?: string
          urgency: number
        }
        Update: {
          created_at?: string
          id?: string
          impact?: number
          item_id?: string
          rater_name?: string
          updated_at?: string
          urgency?: number
        }
        Relationships: [
          {
            foreignKeyName: "home_improvement_ratings_item_id_fkey"
            columns: ["item_id"]
            isOneToOne: false
            referencedRelation: "home_improvement_items"
            referencedColumns: ["id"]
          },
        ]
      }
      investment_instruments: {
        Row: {
          annual_rate: number | null
          bucket_id: string | null
          created_at: string
          currency_code: string | null
          external_ref: string | null
          id: string
          industry: string | null
          instrument_type: string
          is_active: boolean
          maturity_date: string | null
          metadata: Json | null
          monthly_contribution: number | null
          name: string
          notes: string | null
          purchase_date: string | null
          term_months: number | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          annual_rate?: number | null
          bucket_id?: string | null
          created_at?: string
          currency_code?: string | null
          external_ref?: string | null
          id?: string
          industry?: string | null
          instrument_type: string
          is_active?: boolean
          maturity_date?: string | null
          metadata?: Json | null
          monthly_contribution?: number | null
          name: string
          notes?: string | null
          purchase_date?: string | null
          term_months?: number | null
          updated_at?: string
          user_id: string
        }
        Update: {
          annual_rate?: number | null
          bucket_id?: string | null
          created_at?: string
          currency_code?: string | null
          external_ref?: string | null
          id?: string
          industry?: string | null
          instrument_type?: string
          is_active?: boolean
          maturity_date?: string | null
          metadata?: Json | null
          monthly_contribution?: number | null
          name?: string
          notes?: string | null
          purchase_date?: string | null
          term_months?: number | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "investment_instruments_bucket_id_fkey"
            columns: ["bucket_id"]
            isOneToOne: false
            referencedRelation: "user_investment_buckets"
            referencedColumns: ["id"]
          },
        ]
      }
      investment_snapshots: {
        Row: {
          amount: number
          bucket_id: string | null
          created_at: string
          currency_code: string
          gains: number | null
          id: string
          notes: string | null
          snapshot_date: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          amount: number
          bucket_id?: string | null
          created_at?: string
          currency_code: string
          gains?: number | null
          id?: string
          notes?: string | null
          snapshot_date: string
          user_id?: string | null
        }
        Update: {
          amount?: number
          bucket_id?: string | null
          created_at?: string
          currency_code?: string
          gains?: number | null
          id?: string
          notes?: string | null
          snapshot_date?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "investment_snapshots_bucket_id_fkey"
            columns: ["bucket_id"]
            isOneToOne: false
            referencedRelation: "savings_buckets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "investment_snapshots_currency_code_fkey"
            columns: ["currency_code"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
        ]
      }
      investment_statement_import_drafts: {
        Row: {
          created_at: string
          id: string
          period_end: string | null
          period_start: string | null
          rows: NonNullable<Json>
          updated_at: string
          user_id: string
          vendor: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          period_end?: string | null
          period_start?: string | null
          rows?: NonNullable<Json>
          updated_at?: string
          user_id: string
          vendor: string
        }
        Update: {
          created_at?: string
          id?: string
          period_end?: string | null
          period_start?: string | null
          rows?: NonNullable<Json>
          updated_at?: string
          user_id?: string
          vendor?: string
        }
        Relationships: []
      }
      investment_yield_history: {
        Row: {
          bucket_id: string | null
          created_at: string | null
          exchange_rate: number
          id: string
          invested_usd: number
          product_name: string
          realized_income_usd: number | null
          source: string
          user_id: string
          year_month: string
          yield_pct: number
          yield_usd: number
        }
        ComputedFields: never
        Insert: {
          bucket_id?: string | null
          created_at?: string | null
          exchange_rate?: number
          id?: string
          invested_usd?: number
          product_name: string
          realized_income_usd?: number | null
          source?: string
          user_id: string
          year_month: string
          yield_pct?: number
          yield_usd?: number
        }
        Update: {
          bucket_id?: string | null
          created_at?: string | null
          exchange_rate?: number
          id?: string
          invested_usd?: number
          product_name?: string
          realized_income_usd?: number | null
          source?: string
          user_id?: string
          year_month?: string
          yield_pct?: number
          yield_usd?: number
        }
        Relationships: [
          {
            foreignKeyName: "investment_yield_history_bucket_id_fkey"
            columns: ["bucket_id"]
            isOneToOne: false
            referencedRelation: "user_investment_buckets"
            referencedColumns: ["id"]
          },
        ]
      }
      liabilities: {
        Row: {
          as_of_date: string
          created_at: string
          current_balance: number
          id: string
          interest_rate: number | null
          is_active: boolean
          liability_type: string
          name: string
          original_balance: number | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          as_of_date: string
          created_at?: string
          current_balance: number
          id?: string
          interest_rate?: number | null
          is_active?: boolean
          liability_type: string
          name: string
          original_balance?: number | null
          updated_at?: string
          user_id: string
        }
        Update: {
          as_of_date?: string
          created_at?: string
          current_balance?: number
          id?: string
          interest_rate?: number | null
          is_active?: boolean
          liability_type?: string
          name?: string
          original_balance?: number | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      life_events: {
        Row: {
          created_at: string
          date: string
          id: string
          label: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          date: string
          id?: string
          label: string
          user_id: string
        }
        Update: {
          created_at?: string
          date?: string
          id?: string
          label?: string
          user_id?: string
        }
        Relationships: []
      }
      life_reviews: {
        Row: {
          anti_vision_life: string | null
          constraints: string | null
          created_at: string
          daily_levers: string | null
          forced_seller_risk: string | null
          id: string
          no_leverage_confirmed: boolean | null
          one_month_project: string | null
          one_year_lens: string | null
          review_year: number
          updated_at: string
          user_id: string
          vision_life: string | null
        }
        ComputedFields: never
        Insert: {
          anti_vision_life?: string | null
          constraints?: string | null
          created_at?: string
          daily_levers?: string | null
          forced_seller_risk?: string | null
          id?: string
          no_leverage_confirmed?: boolean | null
          one_month_project?: string | null
          one_year_lens?: string | null
          review_year: number
          updated_at?: string
          user_id: string
          vision_life?: string | null
        }
        Update: {
          anti_vision_life?: string | null
          constraints?: string | null
          created_at?: string
          daily_levers?: string | null
          forced_seller_risk?: string | null
          id?: string
          no_leverage_confirmed?: boolean | null
          one_month_project?: string | null
          one_year_lens?: string | null
          review_year?: number
          updated_at?: string
          user_id?: string
          vision_life?: string | null
        }
        Relationships: []
      }
      loan_payments: {
        Row: {
          amount: number
          balance_after: number
          balance_before: number
          created_at: string
          id: string
          insurance: number
          interest: number
          linked_transaction_id: string | null
          loan_id: string
          notes: string | null
          payment_date: string
          payment_type: string
          principal: number
          rate_applied: number
          transaction_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          balance_after: number
          balance_before: number
          created_at?: string
          id?: string
          insurance?: number
          interest?: number
          linked_transaction_id?: string | null
          loan_id: string
          notes?: string | null
          payment_date: string
          payment_type?: string
          principal?: number
          rate_applied?: number
          transaction_id?: string | null
          user_id: string
        }
        Update: {
          amount?: number
          balance_after?: number
          balance_before?: number
          created_at?: string
          id?: string
          insurance?: number
          interest?: number
          linked_transaction_id?: string | null
          loan_id?: string
          notes?: string | null
          payment_date?: string
          payment_type?: string
          principal?: number
          rate_applied?: number
          transaction_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "loan_payments_loan_id_fkey"
            columns: ["loan_id"]
            isOneToOne: false
            referencedRelation: "loans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loan_payments_transaction_id_fkey"
            columns: ["transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      loan_rate_history: {
        Row: {
          created_at: string
          effective_date: string
          id: string
          loan_id: string
          notes: string | null
          rate: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          effective_date: string
          id?: string
          loan_id: string
          notes?: string | null
          rate: number
          user_id: string
        }
        Update: {
          created_at?: string
          effective_date?: string
          id?: string
          loan_id?: string
          notes?: string | null
          rate?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "loan_rate_history_loan_id_fkey"
            columns: ["loan_id"]
            isOneToOne: false
            referencedRelation: "loans"
            referencedColumns: ["id"]
          },
        ]
      }
      loans: {
        Row: {
          created_at: string
          currency_code: string
          current_balance: number
          end_date: string
          id: string
          interest_rate: number
          is_active: boolean
          lender: string | null
          loan_type: string
          monthly_insurance: number
          name: string
          notes: string | null
          original_amount: number
          payment_day: number
          sort_order: number
          start_date: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          currency_code?: string
          current_balance: number
          end_date: string
          id?: string
          interest_rate: number
          is_active?: boolean
          lender?: string | null
          loan_type?: string
          monthly_insurance?: number
          name: string
          notes?: string | null
          original_amount: number
          payment_day?: number
          sort_order?: number
          start_date: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          currency_code?: string
          current_balance?: number
          end_date?: string
          id?: string
          interest_rate?: number
          is_active?: boolean
          lender?: string | null
          loan_type?: string
          monthly_insurance?: number
          name?: string
          notes?: string | null
          original_amount?: number
          payment_day?: number
          sort_order?: number
          start_date?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      net_worth_items: {
        Row: {
          category: string
          created_at: string
          id: string
          item_name: string
          snapshot_date: string
          sort_order: number
          user_id: string
          value_crc: number
        }
        ComputedFields: never
        Insert: {
          category: string
          created_at?: string
          id?: string
          item_name: string
          snapshot_date: string
          sort_order?: number
          user_id: string
          value_crc?: number
        }
        Update: {
          category?: string
          created_at?: string
          id?: string
          item_name?: string
          snapshot_date?: string
          sort_order?: number
          user_id?: string
          value_crc?: number
        }
        Relationships: []
      }
      net_worth_snapshots: {
        Row: {
          created_at: string | null
          id: string
          iliquid_crc: number
          invested_crc: number
          invested_non_pension_crc: number | null
          liabilities_crc: number
          liquid_crc: number
          net_worth_crc: number | null
          notes: string | null
          snapshot_date: string
          source: string
          updated_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          id?: string
          iliquid_crc?: number
          invested_crc?: number
          invested_non_pension_crc?: number | null
          liabilities_crc?: number
          liquid_crc?: number
          net_worth_crc?: never
          notes?: string | null
          snapshot_date: string
          source?: string
          updated_at?: string | null
          user_id: string
        }
        Update: {
          created_at?: string | null
          id?: string
          iliquid_crc?: number
          invested_crc?: number
          invested_non_pension_crc?: number | null
          liabilities_crc?: number
          liquid_crc?: number
          net_worth_crc?: never
          notes?: string | null
          snapshot_date?: string
          source?: string
          updated_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      network_entries: {
        Row: {
          amount: number
          amount_paid: number
          counterpart_id_num: string | null
          counterpart_name: string
          created_at: string
          currency_code: string
          direction: string
          due_date: string | null
          id: string
          notes: string | null
          start_date: string
          status: string
          updated_at: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          amount: number
          amount_paid?: number
          counterpart_id_num?: string | null
          counterpart_name: string
          created_at?: string
          currency_code: string
          direction: string
          due_date?: string | null
          id?: string
          notes?: string | null
          start_date: string
          status?: string
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          amount?: number
          amount_paid?: number
          counterpart_id_num?: string | null
          counterpart_name?: string
          created_at?: string
          currency_code?: string
          direction?: string
          due_date?: string | null
          id?: string
          notes?: string | null
          start_date?: string
          status?: string
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "network_entries_currency_code_fkey"
            columns: ["currency_code"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
        ]
      }
      network_payments: {
        Row: {
          amount: number
          created_at: string
          id: string
          network_entry_id: string
          notes: string | null
          payment_date: string
          payment_method: string | null
        }
        ComputedFields: never
        Insert: {
          amount: number
          created_at?: string
          id?: string
          network_entry_id: string
          notes?: string | null
          payment_date: string
          payment_method?: string | null
        }
        Update: {
          amount?: number
          created_at?: string
          id?: string
          network_entry_id?: string
          notes?: string | null
          payment_date?: string
          payment_method?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "network_payments_network_entry_id_fkey"
            columns: ["network_entry_id"]
            isOneToOne: false
            referencedRelation: "network_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      payment_reminders: {
        Row: {
          amount: number | null
          created_at: string
          currency_code: string
          due_day: number
          id: string
          is_active: boolean
          name: string
          notes: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount?: number | null
          created_at?: string
          currency_code?: string
          due_day: number
          id?: string
          is_active?: boolean
          name: string
          notes?: string | null
          user_id: string
        }
        Update: {
          amount?: number | null
          created_at?: string
          currency_code?: string
          due_day?: number
          id?: string
          is_active?: boolean
          name?: string
          notes?: string | null
          user_id?: string
        }
        Relationships: []
      }
      payment_sources: {
        Row: {
          bank_name: string | null
          code: string
          created_at: string
          is_active: boolean
          name: string
          source_type: string
        }
        ComputedFields: never
        Insert: {
          bank_name?: string | null
          code: string
          created_at?: string
          is_active?: boolean
          name: string
          source_type: string
        }
        Update: {
          bank_name?: string | null
          code?: string
          created_at?: string
          is_active?: boolean
          name?: string
          source_type?: string
        }
        Relationships: []
      }
      portfolio_model_targets: {
        Row: {
          category: string
          created_at: string
          id: string
          sort_order: number
          target_pct: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          category: string
          created_at?: string
          id?: string
          sort_order?: number
          target_pct?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          category?: string
          created_at?: string
          id?: string
          sort_order?: number
          target_pct?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      portfolio_targets: {
        Row: {
          bucket_key: string
          id: string
          label: string
          target_pct_income: number | null
          target_pct_portfolio: number | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          bucket_key: string
          id?: string
          label: string
          target_pct_income?: number | null
          target_pct_portfolio?: number | null
          updated_at?: string
          user_id: string
        }
        Update: {
          bucket_key?: string
          id?: string
          label?: string
          target_pct_income?: number | null
          target_pct_portfolio?: number | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      savings_buckets: {
        Row: {
          bucket_type: string
          created_at: string
          currency_code: string
          current_amount: number
          id: string
          is_active: boolean
          name: string
          notes: string | null
          target_amount: number | null
          target_currency: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          bucket_type: string
          created_at?: string
          currency_code: string
          current_amount?: number
          id?: string
          is_active?: boolean
          name: string
          notes?: string | null
          target_amount?: number | null
          target_currency?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          bucket_type?: string
          created_at?: string
          currency_code?: string
          current_amount?: number
          id?: string
          is_active?: boolean
          name?: string
          notes?: string | null
          target_amount?: number | null
          target_currency?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "savings_buckets_currency_code_fkey"
            columns: ["currency_code"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "savings_buckets_target_currency_fkey"
            columns: ["target_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
        ]
      }
      savings_contributions: {
        Row: {
          amount: number
          bucket_id: string
          created_at: string
          currency_code: string
          date: string
          id: string
          notes: string | null
          transaction_id: string | null
        }
        ComputedFields: never
        Insert: {
          amount: number
          bucket_id: string
          created_at?: string
          currency_code: string
          date: string
          id?: string
          notes?: string | null
          transaction_id?: string | null
        }
        Update: {
          amount?: number
          bucket_id?: string
          created_at?: string
          currency_code?: string
          date?: string
          id?: string
          notes?: string | null
          transaction_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "savings_contributions_bucket_id_fkey"
            columns: ["bucket_id"]
            isOneToOne: false
            referencedRelation: "savings_buckets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "savings_contributions_currency_code_fkey"
            columns: ["currency_code"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "savings_contributions_transaction_id_fkey"
            columns: ["transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      savings_envelopes: {
        Row: {
          annual_rate: number | null
          color: string | null
          counts_as_ahorro: boolean
          created_at: string | null
          custodio: string
          envelope_type: string | null
          id: string
          interest_mode: string | null
          is_active: boolean | null
          name: string
          parent_envelope_id: string | null
          receives_interest: boolean
          sort_order: number | null
          updated_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          annual_rate?: number | null
          color?: string | null
          counts_as_ahorro?: boolean
          created_at?: string | null
          custodio: string
          envelope_type?: string | null
          id?: string
          interest_mode?: string | null
          is_active?: boolean | null
          name: string
          parent_envelope_id?: string | null
          receives_interest?: boolean
          sort_order?: number | null
          updated_at?: string | null
          user_id: string
        }
        Update: {
          annual_rate?: number | null
          color?: string | null
          counts_as_ahorro?: boolean
          created_at?: string | null
          custodio?: string
          envelope_type?: string | null
          id?: string
          interest_mode?: string | null
          is_active?: boolean | null
          name?: string
          parent_envelope_id?: string | null
          receives_interest?: boolean
          sort_order?: number | null
          updated_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "savings_envelopes_parent_envelope_id_fkey"
            columns: ["parent_envelope_id"]
            isOneToOne: false
            referencedRelation: "savings_envelopes"
            referencedColumns: ["id"]
          },
        ]
      }
      self_loan_payments: {
        Row: {
          amount: number
          created_at: string
          from_envelope_id: string | null
          id: string
          linked_transaction_id: string | null
          notes: string | null
          payment_date: string
          self_loan_id: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          created_at?: string
          from_envelope_id?: string | null
          id?: string
          linked_transaction_id?: string | null
          notes?: string | null
          payment_date: string
          self_loan_id: string
        }
        Update: {
          amount?: number
          created_at?: string
          from_envelope_id?: string | null
          id?: string
          linked_transaction_id?: string | null
          notes?: string | null
          payment_date?: string
          self_loan_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "self_loan_payments_from_envelope_id_fkey"
            columns: ["from_envelope_id"]
            isOneToOne: false
            referencedRelation: "savings_envelopes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "self_loan_payments_linked_transaction_id_fkey"
            columns: ["linked_transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "self_loan_payments_self_loan_id_fkey"
            columns: ["self_loan_id"]
            isOneToOne: false
            referencedRelation: "self_loans"
            referencedColumns: ["id"]
          },
        ]
      }
      self_loans: {
        Row: {
          amount_repaid: number
          balance_remaining: number | null
          created_at: string
          currency_code: string
          description: string
          due_date: string | null
          envelope_split: Json | null
          id: string
          linked_transaction_id: string | null
          loan_date: string
          notes: string | null
          original_amount: number
          source_account_id: string
          source_envelope_id: string | null
          status: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount_repaid?: number
          balance_remaining?: never
          created_at?: string
          currency_code: string
          description: string
          due_date?: string | null
          envelope_split?: Json | null
          id?: string
          linked_transaction_id?: string | null
          loan_date: string
          notes?: string | null
          original_amount: number
          source_account_id: string
          source_envelope_id?: string | null
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          amount_repaid?: number
          balance_remaining?: never
          created_at?: string
          currency_code?: string
          description?: string
          due_date?: string | null
          envelope_split?: Json | null
          id?: string
          linked_transaction_id?: string | null
          loan_date?: string
          notes?: string | null
          original_amount?: number
          source_account_id?: string
          source_envelope_id?: string | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "self_loans_currency_code_fkey"
            columns: ["currency_code"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "self_loans_linked_transaction_id_fkey"
            columns: ["linked_transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "self_loans_source_account_id_fkey"
            columns: ["source_account_id"]
            isOneToOne: false
            referencedRelation: "financial_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "self_loans_source_envelope_id_fkey"
            columns: ["source_envelope_id"]
            isOneToOne: false
            referencedRelation: "savings_envelopes"
            referencedColumns: ["id"]
          },
        ]
      }
      sheets_sync_config: {
        Row: {
          created_at: string
          data_start_row: number
          display_name: string | null
          format_type: string
          header_row: number
          id: string
          is_active: boolean
          last_row_synced: number | null
          last_synced_at: string | null
          notes: string | null
          sheet_name: string
          spreadsheet_id: string
          sync_type: string
          updated_at: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          data_start_row?: number
          display_name?: string | null
          format_type?: string
          header_row?: number
          id?: string
          is_active?: boolean
          last_row_synced?: number | null
          last_synced_at?: string | null
          notes?: string | null
          sheet_name: string
          spreadsheet_id: string
          sync_type: string
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          created_at?: string
          data_start_row?: number
          display_name?: string | null
          format_type?: string
          header_row?: number
          id?: string
          is_active?: boolean
          last_row_synced?: number | null
          last_synced_at?: string | null
          notes?: string | null
          sheet_name?: string
          spreadsheet_id?: string
          sync_type?: string
          updated_at?: string
          user_id?: string | null
        }
        Relationships: []
      }
      sheets_sync_log: {
        Row: {
          config_id: string
          error_message: string | null
          id: string
          rows_inserted: number
          rows_processed: number
          rows_skipped: number
          rows_updated: number
          status: string
          synced_at: string
        }
        ComputedFields: never
        Insert: {
          config_id: string
          error_message?: string | null
          id?: string
          rows_inserted?: number
          rows_processed?: number
          rows_skipped?: number
          rows_updated?: number
          status?: string
          synced_at?: string
        }
        Update: {
          config_id?: string
          error_message?: string | null
          id?: string
          rows_inserted?: number
          rows_processed?: number
          rows_skipped?: number
          rows_updated?: number
          status?: string
          synced_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sheets_sync_log_config_id_fkey"
            columns: ["config_id"]
            isOneToOne: false
            referencedRelation: "sheets_sync_config"
            referencedColumns: ["id"]
          },
        ]
      }
      transaction_audit_log: {
        Row: {
          changed_at: string
          changed_fields: string[] | null
          id: string
          new_data: Json | null
          old_data: Json | null
          operation: string
          transaction_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          changed_at?: string
          changed_fields?: string[] | null
          id?: string
          new_data?: Json | null
          old_data?: Json | null
          operation: string
          transaction_id: string
          user_id: string
        }
        Update: {
          changed_at?: string
          changed_fields?: string[] | null
          id?: string
          new_data?: Json | null
          old_data?: Json | null
          operation?: string
          transaction_id?: string
          user_id?: string
        }
        Relationships: []
      }
      transaction_categories: {
        Row: {
          category_type: string
          code: string
          created_at: string
          group_gasto: string | null
          is_active: boolean
          is_passive_income: boolean
          is_settlement: boolean
          is_survival_expense: boolean
          name: string
          parent_code: string | null
          sort_order: number | null
        }
        ComputedFields: never
        Insert: {
          category_type: string
          code: string
          created_at?: string
          group_gasto?: string | null
          is_active?: boolean
          is_passive_income?: boolean
          is_settlement?: boolean
          is_survival_expense?: boolean
          name: string
          parent_code?: string | null
          sort_order?: number | null
        }
        Update: {
          category_type?: string
          code?: string
          created_at?: string
          group_gasto?: string | null
          is_active?: boolean
          is_passive_income?: boolean
          is_settlement?: boolean
          is_survival_expense?: boolean
          name?: string
          parent_code?: string | null
          sort_order?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "transaction_categories_parent_code_fkey"
            columns: ["parent_code"]
            isOneToOne: false
            referencedRelation: "transaction_categories"
            referencedColumns: ["code"]
          },
        ]
      }
      transaction_inbox: {
        Row: {
          account_id: string | null
          created_at: string
          duplicate_of_tx_id: string | null
          email_date: string | null
          email_id: string
          extracted: Json | null
          id: string
          raw_sender: string | null
          raw_snippet: string | null
          raw_subject: string | null
          status: string
          transfer_registered: boolean
          user_id: string
        }
        ComputedFields: never
        Insert: {
          account_id?: string | null
          created_at?: string
          duplicate_of_tx_id?: string | null
          email_date?: string | null
          email_id: string
          extracted?: Json | null
          id?: string
          raw_sender?: string | null
          raw_snippet?: string | null
          raw_subject?: string | null
          status?: string
          transfer_registered?: boolean
          user_id: string
        }
        Update: {
          account_id?: string | null
          created_at?: string
          duplicate_of_tx_id?: string | null
          email_date?: string | null
          email_id?: string
          extracted?: Json | null
          id?: string
          raw_sender?: string | null
          raw_snippet?: string | null
          raw_subject?: string | null
          status?: string
          transfer_registered?: boolean
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "transaction_inbox_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "connected_email_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transaction_inbox_duplicate_of_tx_id_fkey"
            columns: ["duplicate_of_tx_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      transactions: {
        Row: {
          account_id: string | null
          amount: number | null
          amount_usd: number | null
          balance_after_cash: number | null
          balance_after_debit: number | null
          balance_total: number | null
          category_code: string | null
          concept: string | null
          created_at: string
          currency_code: string
          date: string | null
          day: number | null
          detail: string | null
          exchange_rate_used: number | null
          expense_group: string | null
          external_id: string | null
          id: string
          investment_bucket_id: string | null
          is_passive_income: boolean
          is_receipt_group: boolean
          is_settlement: boolean
          is_survival_expense: boolean
          loan_id: string | null
          month: number | null
          movement_type: string | null
          notes: string | null
          parent_transaction_id: string | null
          period_cut: string | null
          raw_label: string | null
          source: string
          statement_label: string | null
          suggested_envelope_id: string | null
          updated_at: string
          user_id: string | null
          vendor: string | null
          weekday: number | null
          year: number | null
        }
        ComputedFields: never
        Insert: {
          account_id?: string | null
          amount?: number | null
          amount_usd?: number | null
          balance_after_cash?: number | null
          balance_after_debit?: number | null
          balance_total?: number | null
          category_code?: string | null
          concept?: string | null
          created_at?: string
          currency_code?: string
          date?: string | null
          day?: never
          detail?: string | null
          exchange_rate_used?: number | null
          expense_group?: string | null
          external_id?: string | null
          id?: string
          investment_bucket_id?: string | null
          is_passive_income?: boolean
          is_receipt_group?: boolean
          is_settlement?: boolean
          is_survival_expense?: boolean
          loan_id?: string | null
          month?: never
          movement_type?: string | null
          notes?: string | null
          parent_transaction_id?: string | null
          period_cut?: string | null
          raw_label?: string | null
          source?: string
          statement_label?: string | null
          suggested_envelope_id?: string | null
          updated_at?: string
          user_id?: string | null
          vendor?: string | null
          weekday?: never
          year?: never
        }
        Update: {
          account_id?: string | null
          amount?: number | null
          amount_usd?: number | null
          balance_after_cash?: number | null
          balance_after_debit?: number | null
          balance_total?: number | null
          category_code?: string | null
          concept?: string | null
          created_at?: string
          currency_code?: string
          date?: string | null
          day?: never
          detail?: string | null
          exchange_rate_used?: number | null
          expense_group?: string | null
          external_id?: string | null
          id?: string
          investment_bucket_id?: string | null
          is_passive_income?: boolean
          is_receipt_group?: boolean
          is_settlement?: boolean
          is_survival_expense?: boolean
          loan_id?: string | null
          month?: never
          movement_type?: string | null
          notes?: string | null
          parent_transaction_id?: string | null
          period_cut?: string | null
          raw_label?: string | null
          source?: string
          statement_label?: string | null
          suggested_envelope_id?: string | null
          updated_at?: string
          user_id?: string | null
          vendor?: string | null
          weekday?: never
          year?: never
        }
        Relationships: [
          {
            foreignKeyName: "transactions_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "financial_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_category_code_fkey"
            columns: ["category_code"]
            isOneToOne: false
            referencedRelation: "transaction_categories"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "transactions_currency_code_fkey"
            columns: ["currency_code"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "transactions_investment_bucket_id_fkey"
            columns: ["investment_bucket_id"]
            isOneToOne: false
            referencedRelation: "user_investment_buckets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_loan_id_fkey"
            columns: ["loan_id"]
            isOneToOne: false
            referencedRelation: "loans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_parent_transaction_id_fkey"
            columns: ["parent_transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_suggested_envelope_id_fkey"
            columns: ["suggested_envelope_id"]
            isOneToOne: false
            referencedRelation: "savings_envelopes"
            referencedColumns: ["id"]
          },
        ]
      }
      user_financial_config: {
        Row: {
          allocation_targets: Json | null
          crash_alert_fired_peak: number | null
          crash_letter: string | null
          crash_trigger_pct: number
          created_at: string
          debank_access_key: string | null
          fcf_target_ratio: number
          fire_date_slip_alert_months: number
          fire_expected_return: number
          fire_inflation_rate: number
          fire_target_monthly_exp: number | null
          fire_withdrawal_rate: number
          gmail_connected_at: string | null
          gmail_email: string | null
          gmail_refresh_token: string | null
          goal_funding_alert_ratio: number
          life_anti_vision: string | null
          life_vision: string | null
          lifestyle_exclude_categories: string[] | null
          net_worth_peak_crc: number | null
          net_worth_peak_date: string | null
          preferred_currency: string | null
          runway_green_months: number
          runway_yellow_months: number
          savings_rate_green: number
          savings_rate_yellow: number
          updated_at: string
          user_id: string
          wealth_day_date: string | null
        }
        ComputedFields: never
        Insert: {
          allocation_targets?: Json | null
          crash_alert_fired_peak?: number | null
          crash_letter?: string | null
          crash_trigger_pct?: number
          created_at?: string
          debank_access_key?: string | null
          fcf_target_ratio?: number
          fire_date_slip_alert_months?: number
          fire_expected_return?: number
          fire_inflation_rate?: number
          fire_target_monthly_exp?: number | null
          fire_withdrawal_rate?: number
          gmail_connected_at?: string | null
          gmail_email?: string | null
          gmail_refresh_token?: string | null
          goal_funding_alert_ratio?: number
          life_anti_vision?: string | null
          life_vision?: string | null
          lifestyle_exclude_categories?: string[] | null
          net_worth_peak_crc?: number | null
          net_worth_peak_date?: string | null
          preferred_currency?: string | null
          runway_green_months?: number
          runway_yellow_months?: number
          savings_rate_green?: number
          savings_rate_yellow?: number
          updated_at?: string
          user_id: string
          wealth_day_date?: string | null
        }
        Update: {
          allocation_targets?: Json | null
          crash_alert_fired_peak?: number | null
          crash_letter?: string | null
          crash_trigger_pct?: number
          created_at?: string
          debank_access_key?: string | null
          fcf_target_ratio?: number
          fire_date_slip_alert_months?: number
          fire_expected_return?: number
          fire_inflation_rate?: number
          fire_target_monthly_exp?: number | null
          fire_withdrawal_rate?: number
          gmail_connected_at?: string | null
          gmail_email?: string | null
          gmail_refresh_token?: string | null
          goal_funding_alert_ratio?: number
          life_anti_vision?: string | null
          life_vision?: string | null
          lifestyle_exclude_categories?: string[] | null
          net_worth_peak_crc?: number | null
          net_worth_peak_date?: string | null
          preferred_currency?: string | null
          runway_green_months?: number
          runway_yellow_months?: number
          savings_rate_green?: number
          savings_rate_yellow?: number
          updated_at?: string
          user_id?: string
          wealth_day_date?: string | null
        }
        Relationships: []
      }
      user_investment_buckets: {
        Row: {
          account_id: string | null
          baseline_date: string | null
          baseline_value_crc: number | null
          bucket_type: string
          color: string | null
          concept_map: Json | null
          created_at: string | null
          display_category: string
          id: string
          industry: string | null
          is_active: boolean | null
          liquidity_tier: string
          name: string
          portfolio_model_category: string | null
          sell_trigger: string | null
          sort_order: number | null
          thesis: string | null
          updated_at: string | null
          user_id: string
          vendors: string[] | null
        }
        ComputedFields: never
        Insert: {
          account_id?: string | null
          baseline_date?: string | null
          baseline_value_crc?: number | null
          bucket_type: string
          color?: string | null
          concept_map?: Json | null
          created_at?: string | null
          display_category?: string
          id?: string
          industry?: string | null
          is_active?: boolean | null
          liquidity_tier?: string
          name: string
          portfolio_model_category?: string | null
          sell_trigger?: string | null
          sort_order?: number | null
          thesis?: string | null
          updated_at?: string | null
          user_id: string
          vendors?: string[] | null
        }
        Update: {
          account_id?: string | null
          baseline_date?: string | null
          baseline_value_crc?: number | null
          bucket_type?: string
          color?: string | null
          concept_map?: Json | null
          created_at?: string | null
          display_category?: string
          id?: string
          industry?: string | null
          is_active?: boolean | null
          liquidity_tier?: string
          name?: string
          portfolio_model_category?: string | null
          sell_trigger?: string | null
          sort_order?: number | null
          thesis?: string | null
          updated_at?: string | null
          user_id?: string
          vendors?: string[] | null
        }
        Relationships: [
          {
            foreignKeyName: "user_investment_buckets_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "financial_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      user_profiles: {
        Row: {
          created_at: string
          display_name: string | null
          gmail_connected_at: string | null
          gmail_email: string | null
          gmail_refresh_token: string | null
          main_currency: string
          monthly_income: number | null
          onboarding_done: boolean
          savings_goal_pct: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          display_name?: string | null
          gmail_connected_at?: string | null
          gmail_email?: string | null
          gmail_refresh_token?: string | null
          main_currency?: string
          monthly_income?: number | null
          onboarding_done?: boolean
          savings_goal_pct?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          display_name?: string | null
          gmail_connected_at?: string | null
          gmail_email?: string | null
          gmail_refresh_token?: string | null
          main_currency?: string
          monthly_income?: number | null
          onboarding_done?: boolean
          savings_goal_pct?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      user_telegram_config: {
        Row: {
          chat_id: string
          created_at: string
          is_active: boolean
          oracle_history: NonNullable<Json>
          user_id: string
        }
        ComputedFields: never
        Insert: {
          chat_id: string
          created_at?: string
          is_active?: boolean
          oracle_history?: NonNullable<Json>
          user_id: string
        }
        Update: {
          chat_id?: string
          created_at?: string
          is_active?: boolean
          oracle_history?: NonNullable<Json>
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      get_user_transactions:
        | {
            Args: { p_start_date?: string }
            Returns: {
              amount: number
              category_code: string
              concept: string
              date: string
              expense_group: string
              is_passive_income: boolean
              is_settlement: boolean
              is_survival_expense: boolean
              movement_type: string
              vendor: string
            }[]
          }
        | {
            Args: { p_start_date?: string; p_user_id: string }
            Returns: {
              amount: number
              category_code: string
              concept: string
              date: string
              expense_group: string
              is_passive_income: boolean
              is_settlement: boolean
              is_survival_expense: boolean
              movement_type: string
              vendor: string
            }[]
          }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
